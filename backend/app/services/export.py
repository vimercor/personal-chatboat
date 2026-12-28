"""Tier-one export: a zip of the database rows and the memory markdown.

Spec §8 makes the database conversation tables and ``memory/**`` the portable
state. Everything else — scheduled OpenCode state, tool calls, permissions,
settings, backups — is local to one install and is never exported.

``messages`` drops ``status='streaming'`` rows (tier Ephemeral: a half-written
row restored at ``streaming`` would never be adopted by ``_provider_messages``
and would render as in-flight forever). Every role, including ``role='context'``
briefings, is exported.
"""

from __future__ import annotations

import io
import json
import sqlite3
import zipfile
from datetime import UTC, datetime
from pathlib import Path

from app.services.data_dir import APP_NAME, MANIFEST_SCHEMA, manifest_path

# Order matters on restore: referenced tables before their referrers.
_TABLES = ("agents", "threads", "messages", "session_notes")
# Rows a restore must never adopt (spec §8, tier Ephemeral).
_EXCLUDED_STATUSES = ("streaming",)


def _rows(conn: sqlite3.Connection, table: str) -> list[dict[str, object]]:
    """Return the exportable rows of *table* as plain column dicts, by id."""
    query = f"SELECT * FROM {table}"
    params: tuple[str, ...] = ()
    if table == "messages":
        placeholders = ", ".join("?" for _ in _EXCLUDED_STATUSES)
        query += f" WHERE status NOT IN ({placeholders})"
        params = _EXCLUDED_STATUSES
    query += " ORDER BY id"
    return [dict(row) for row in conn.execute(query, params)]


def _jsonl(rows: list[dict[str, object]]) -> bytes:
    """Serialize rows as UTF-8 JSONL, one object per line, empty when no rows."""
    if not rows:
        return b""
    return (
        "\n".join(json.dumps(row, ensure_ascii=False) for row in rows) + "\n"
    ).encode("utf-8")


def _manifest_bytes(data_dir: Path) -> bytes:
    """Return the data directory's manifest, or a minimal one when absent."""
    path = manifest_path(data_dir)
    if path.is_file():
        return path.read_bytes()
    fallback = {
        "app": APP_NAME,
        "created": datetime.now(UTC).isoformat(),
        "schema": MANIFEST_SCHEMA,
    }
    return (json.dumps(fallback, indent=2) + "\n").encode("utf-8")


def _memory_files(data_dir: Path) -> list[Path]:
    """Return every ``memory/**/*.md`` file, sorted; optional and may be empty."""
    memory = Path(data_dir) / "memory"
    if not memory.is_dir():
        return []
    return sorted(path for path in memory.rglob("*.md") if path.is_file())


def build_export(conn: sqlite3.Connection, data_dir: Path) -> bytes:
    """Build the tier-one zip: manifest, four JSONL files, and memory markdown."""
    data_dir = Path(data_dir)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("manifest.json", _manifest_bytes(data_dir))
        for table in _TABLES:
            archive.writestr(f"{table}.jsonl", _jsonl(_rows(conn, table)))
        for path in _memory_files(data_dir):
            archive.write(path, path.relative_to(data_dir).as_posix())
    return buffer.getvalue()


def export_filename(now: datetime | None = None) -> str:
    """Return the download filename, dated in UTC for stable sorting."""
    stamp = (now or datetime.now(UTC)).strftime("%Y-%m-%d")
    return f"personal-chatbot-export-{stamp}.zip"
