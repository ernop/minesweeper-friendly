"""Extract the player's game records and traces from Firefox IndexedDB.

Reads the origin's IndexedDB SQLite file read-only in place (no copy, no
browser) and decodes Firefox's snappy-compressed structured clones with
dfindexeddb. Output shapes match the game's own exports so every analysis
reads one format:

- ``history.json``: ``{historyKey: [records in play order]}`` ("export history")
- ``traces.jsonl.gz``: one "export traces" object per line (typed arrays as
  plain lists)
- ``play-spans.json``: every board put into play, finished or abandoned, in
  start order (play-limits.js; recorded since 2026-10-12)
- ``extract.json``: when the extract was taken (``extractedAtMs``, just
  before the one read transaction that reads every store), how many
  records and traces were skipped as pending, the inventory of the traces
  written (``[mode, endedAt, outcome]``), and the SHA-256 of the bytes
  written to each file, hashed as they were written (``files``), so a
  reader can tell these files from another extract's or a replaced one,
  and the SHA-256 of the extractor code that ran (``code``): run as a
  script, this file reads its own bytes once and runs from a private copy
  of them, so the hash names the code that produced the files. It is removed before anything is written and written last, so
  it certifies a completed extract.

Records and traces still marked ``evaluationPending`` are skipped, as the
exports skip them.

Usage::

    .venv/bin/python extract_idb.py IDB_SQLITE OUT_DIR

IDB_SQLITE is e.g. ``~/.mozilla/firefox/<profile>/storage/default/
https+++minesweeper-friendly.fuseki.net/idb/<hash>-er.sqlite``.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import importlib.util
import json
import math
import time
import pathlib
import sqlite3
import struct
import tempfile
from typing import Any, BinaryIO

from dfindexeddb.indexeddb import types
from dfindexeddb.indexeddb.firefox import definitions, gecko

DB_NAME = "minesweeper-friendly"
CODE = "analysis/mentation_eval/extract_idb.py"  # as extract.json names this file's hash
TRACE_STORE = "traces"
RECORD_STORE = "records"
PLAY_SPAN_STORE = "playSpans"

# SpiderMonkey Scalar::Type -> struct format of one element.
SCALAR_FORMATS: dict[int, str] = {
    0: "b", 1: "B", 2: "h", 3: "H", 4: "i", 5: "I", 6: "f", 7: "d", 8: "B",
}


class TypedCloneDecoder(gecko.JSStructuredCloneDecoder):
    """dfindexeddb's decoder, keeping typed-array element types and int32 sign."""

    def _StartRead(self) -> Any:
        tag, data = self._PeekTagAndData()
        if tag == definitions.StructuredDataType.INT32:
            self._DecodeTagAndData()
            return struct.unpack("<i", struct.pack("<I", data))[0]
        return super()._StartRead()

    def _DecodeTypedArray(self, array_type: int, number_elements: int, is_version1: bool = False) -> Any:
        if is_version1 or array_type not in SCALAR_FORMATS:
            raise ValueError(f"unsupported typed array type {array_type} (v1={is_version1})")
        self.all_objects.append(None)
        slot = len(self.all_objects) - 1
        buffer = self._StartRead()
        _, byte_offset = self.decoder.DecodeUint64()
        fmt = SCALAR_FORMATS[array_type]
        size = struct.calcsize(fmt)
        count = (len(buffer) - byte_offset) // size if number_elements == -1 else number_elements
        values = list(struct.unpack_from(f"<{count}{fmt}", buffer, byte_offset))
        self.all_objects[slot] = values
        return values


def to_json(value: Any) -> Any:
    """Plain JSON value; undefined object properties are dropped like JSON.stringify."""
    if isinstance(value, dict):
        return {k: to_json(v) for k, v in value.items() if not isinstance(v, types.Undefined)}
    if isinstance(value, types.JSArray):
        return [None if isinstance(v, types.Undefined) else to_json(v) for v in value.values]
    if isinstance(value, list):
        return [to_json(v) for v in value]
    if isinstance(value, types.Null):
        return None
    if isinstance(value, float) and value.is_integer() and math.isfinite(value):
        return int(value)
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    raise TypeError(f"unexpected decoded value type {type(value).__name__}")


def decode_value(idb_path: pathlib.Path, data: bytes, file_ids: str | None) -> Any:
    if file_ids is None:
        return TypedCloneDecoder.FromBytes(data)
    # A leading "." marks the structured clone itself stored out of line.
    ids = file_ids.split(" ")
    if not ids[0].startswith("."):
        raise ValueError(f"value references blobs, not an out-of-line clone: {file_ids!r}")
    blob = idb_path.with_suffix(".files") / ids[0][1:]
    return TypedCloneDecoder.FromBytes(blob.read_bytes())


def store_rows(conn: sqlite3.Connection, store: str):
    (store_id,) = conn.execute("SELECT id FROM object_store WHERE name = ?", (store,)).fetchone()
    yield from conn.execute(
        "SELECT key, data, file_ids FROM object_data WHERE object_store_id = ? ORDER BY key", (store_id,))


def trace_key(key: bytes) -> int:
    """The endedAt a trace-store key encodes (the store's key path)."""
    ended = to_json(gecko.IDBKey.FromBytes(key).value)
    if type(ended) is not int:
        raise ValueError(f"unexpected trace key {ended!r}")
    return ended


def check_trace_key(ended: int, trace: dict) -> None:
    """Raises unless the trace sits under its own endedAt, so a reader that
    picks traces by key (two_stage_count.py) picks what this extract lists."""
    if trace["endedAt"] != ended:
        raise ValueError(f"trace key {ended} disagrees with trace.endedAt {trace['endedAt']!r}")


class Sha256Writer:
    """Passes bytes on to a file and hashes exactly those bytes, so an
    extract certifies what it wrote, not a file as it is when read back."""

    def __init__(self, out: BinaryIO) -> None:
        self.out = out
        self.sha256 = hashlib.sha256()

    def write(self, data: bytes) -> int:
        self.sha256.update(data)
        return self.out.write(data)

    def flush(self) -> None:
        self.out.flush()


def write_hashed(path: pathlib.Path, data: bytes) -> str:
    """Writes data to path and returns the SHA-256 of the bytes written."""
    path.write_bytes(data)
    return hashlib.sha256(data).hexdigest()


def main(code: dict[str, str]) -> None:
    """The extract, recording code (the extractor's hash as run) in extract.json."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("idb_sqlite", type=pathlib.Path)
    parser.add_argument("out_dir", type=pathlib.Path)
    args = parser.parse_args()
    idb_path: pathlib.Path = args.idb_sqlite.resolve()
    conn = sqlite3.connect(f"{idb_path.as_uri()}?mode=ro", uri=True)
    (name,) = conn.execute("SELECT name FROM database").fetchone()
    if name != DB_NAME:
        raise ValueError(f"{idb_path} holds database {name!r}, not {DB_NAME!r}")
    args.out_dir.mkdir(parents=True, exist_ok=True)
    (args.out_dir / "extract.json").unlink(missing_ok=True)
    # One read transaction, so the stores agree with each other as of one moment.
    extracted_at_ms = time.time_ns() // 1_000_000
    conn.execute("BEGIN")

    history: dict[str, list[Any]] = {}
    pending = {"records": 0, "traces": 0}
    for key, data, file_ids in store_rows(conn, RECORD_STORE):
        history_key = gecko.IDBKey.FromBytes(key).value[0]
        record = to_json(decode_value(idb_path, data, file_ids))
        if record.get("evaluationPending") is True:
            pending["records"] += 1
            continue
        history.setdefault(history_key, []).append(record)
    files = {"history.json": write_hashed(args.out_dir / "history.json",
                                          json.dumps(history, separators=(",", ":")).encode())}

    inventory = []
    with open(args.out_dir / "traces.jsonl.gz", "wb") as raw:
        hashed = Sha256Writer(raw)
        with gzip.GzipFile(fileobj=hashed, mode="wb") as out:
            for key, data, file_ids in store_rows(conn, TRACE_STORE):
                trace = to_json(decode_value(idb_path, data, file_ids))
                check_trace_key(trace_key(key), trace)
                if trace.get("evaluationPending") is True:
                    pending["traces"] += 1
                    continue
                out.write((json.dumps(trace, separators=(",", ":")) + "\n").encode())
                inventory.append([trace["mode"], trace["endedAt"], trace["outcome"]])
    files["traces.jsonl.gz"] = hashed.sha256.hexdigest()
    spans = sorted((to_json(decode_value(idb_path, data, file_ids)) for _key, data, file_ids
                    in store_rows(conn, PLAY_SPAN_STORE)), key=lambda span: span["startedAt"])
    conn.execute("COMMIT")
    files["play-spans.json"] = write_hashed(args.out_dir / "play-spans.json",
                                            json.dumps(spans, separators=(",", ":")).encode())
    (args.out_dir / "extract.json").write_text(json.dumps(
        {"extractedAtMs": extracted_at_ms, "oneReadTransaction": True, "skippedPending": pending,
         "traces": inventory, "files": files, "code": code}) + "\n")
    print(json.dumps({"records": sum(len(v) for v in history.values()), "historyKeys": len(history),
                      "traces": len(inventory), "playSpans": len(spans), "skippedPending": pending}))


def run_from_snapshot() -> None:
    """Runs main from a private copy of this file's bytes, read once and
    hashed, so a change to the file on disk during or after the extract
    cannot hide which code wrote it."""
    raw = pathlib.Path(__file__).read_bytes()
    code = {CODE: hashlib.sha256(raw).hexdigest()}
    with tempfile.TemporaryDirectory(prefix="extract-idb-") as tmp:
        copy = pathlib.Path(tmp) / "extract_idb.py"
        copy.write_bytes(raw)
        spec = importlib.util.spec_from_file_location("extract_idb_snapshot", copy)
        snapshot = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(snapshot)
        snapshot.main(code)


if __name__ == "__main__":
    run_from_snapshot()
