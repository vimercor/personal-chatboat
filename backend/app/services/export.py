"""Tier-one export: a zip of the database rows and the memory markdown.

Spec §8 makes the database conversation tables and ``memory/**`` the portable
state. Everything else — scheduled OpenCode state, tool calls, permissions,
settings, backups — is local to one install and is never exported.

``projects`` and ``folders`` are Owned because threads reference them: exporting
``threads.project_id``/``folder_id`` without their referrers either fails the
restore under foreign keys or, with foreign keys off, silently binds the thread
to whatever unrelated project or folder now holds that id on the target.
``projects.memory_key`` is also the only map from ``memory/projects/<key>``
back to a row, so without ``projects`` the project memory that does travel is
silently orphaned on the target.

``messages`` drops ``status='streaming'`` rows (tier Ephemeral: a half-written
row restored at ``streaming`` would never be adopted by ``_provider_messages``
and would render as in-flight forever). Every role, including ``role='context'``
briefings, is exported.

All database rows and the memory-file listing are read inside one transaction so
the archive is a consistent snapshot: a thread created or deleted between two
``SELECT`` calls cannot yield a zip that is missing that thread's messages.
"""

from __future__ import annotations

import io
import json
import logging
import sqlite3
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import BinaryIO

from app.services.data_dir import APP_NAME, MANIFEST_SCHEMA, manifest_path

log = logging.getLogger(__name__)

# Order matters on restore: referenced tables before their referrers.
# ``folders`` references ``projects`` and itself (``parent_id``). Ordering by id
# is enough only because nesting is unreachable today — ``services/folders.py``
# rejects ``parent_id`` on create and update never sets it, so every exported
# row has ``parent_id IS NULL``. A reparented folder (id 10 under a later id
# 11) would export children-first and fail the restore under foreign keys, so
# a depth order would be needed if nesting is ever enabled.
_TABLES = (
    "projects",
    "folders",
    "agents",
    "threads",
    "messages",
    "session_notes",
)
# Rows a restore must never adopt (spec §8, tier Ephemeral).
_EXCLUDED_STATUSES = ("streaming",)


def _table_query(table: str) -> tuple[str, tuple[str, ...]]:
    """Return the SELECT and parameters for the exportable rows of *table*."""
    query = f"SELECT * FROM {table}"
    params: tuple[str, ...] = ()
    if table == "messages":
        placeholders = ", ".join("?" for _ in _EXCLUDED_STATUSES)
        query += f" WHERE status NOT IN ({placeholders})"
        params = _EXCLUDED_STATUSES
    query += " ORDER BY id"
    return query, params


def _rows(conn: sqlite3.Connection, table: str) -> list[dict[str, object]]:
    """Return the exportable rows of *table* as plain column dicts, by id."""
    query, params = _table_query(table)
    return [dict(row) for row in conn.execute(query, params)]


def _jsonl(rows: list[dict[str, object]]) -> bytes:
    """Serialize rows as UTF-8 JSONL, one object per line, empty when no rows."""
    if not rows:
        return b""
    return (
        "\n".join(json.dumps(row, ensure_ascii=False) for row in rows) + "\n"
    ).encode("utf-8")


def _manifest_bytes(data_dir: Path) -> bytes:
    """Return the data directory's manifest, or a minimal one when unusable.

    An absent or unreadable manifest yields only ``app`` and ``schema``. No
    ``created`` is invented: an export-time timestamp would be a provenance
    claim this archive cannot make.
    """
    path = manifest_path(data_dir)
    if path.is_file():
        try:
            return path.read_bytes()
        except OSError:
            log.warning("unreadable manifest; exporting app and schema only: %s", path)
    fallback = {"app": APP_NAME, "schema": MANIFEST_SCHEMA}
    return (json.dumps(fallback, indent=2) + "\n").encode("utf-8")


def _memory_files(data_dir: Path) -> list[Path]:
    """Return every ``memory/**/*.md`` file, sorted; optional and may be empty.

    Symlinked leaves are skipped, so a link to a file outside ``data/`` cannot
    be embedded in the archive. Symlinked directories are not recursed.
    """
    memory = Path(data_dir) / "memory"
    if not memory.is_dir():
        return []
    return sorted(
        path
        for path in memory.rglob("*.md")
        if not path.is_symlink() and path.is_file()
    )


def write_export(conn: sqlite3.Connection, data_dir: Path, target: BinaryIO) -> None:
    """Write the tier-one zip to *target*, streaming rows and files.

    Every read happens inside one deferred transaction on *conn*, which is then
    committed (or rolled back) before returning so no transaction is left open
    on the shared request connection. Rows are serialized one at a time into
    the archive; memory files are copied in chunks by ``ZipFile.write``.
    """
    data_dir = Path(data_dir)
    conn.execute("BEGIN")
    try:
        memory_files = _memory_files(data_dir)
        manifest = _manifest_bytes(data_dir)
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("manifest.json", manifest)
            for table in _TABLES:
                query, params = _table_query(table)
                with archive.open(f"{table}.jsonl", "w") as entry:
                    for row in conn.execute(query, params):
                        entry.write(
                            json.dumps(dict(row), ensure_ascii=False).encode("utf-8")
                        )
                        entry.write(b"\n")
            for path in memory_files:
                archive.write(path, path.relative_to(data_dir).as_posix())
    except BaseException:
        if conn.in_transaction:
            conn.rollback()
        raise
    else:
        conn.commit()


def build_export(conn: sqlite3.Connection, data_dir: Path) -> bytes:
    """Build the tier-one zip in memory: manifest, JSONL tables, memory markdown."""
    buffer = io.BytesIO()
    write_export(conn, data_dir, buffer)
    return buffer.getvalue()


def export_filename(now: datetime | None = None) -> str:
    """Return the download filename, dated in UTC for stable sorting."""
    stamp = (now or datetime.now(UTC)).strftime("%Y-%m-%d")
    return f"personal-chatbot-export-{stamp}.zip"
