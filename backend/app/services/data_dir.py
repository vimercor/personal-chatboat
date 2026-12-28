"""Bootstrap the app's ``data/`` directory and its ``manifest.json``.

``data/`` is the app's complete, copyable state: the SQLite database, dated
snapshots, and the markdown memory files. This module owns only the directory
skeleton and the manifest; the memory files themselves are seeded from
``app/memory_templates/`` by ``services.agent_memory`` when first written.
"""

from __future__ import annotations

import json
import logging
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

log = logging.getLogger(__name__)

# Bumped when the on-disk layout needs an additive migration.
MANIFEST_SCHEMA = 1
APP_NAME = "personal-chatbot"

# Shipped, tracked templates: ``backend/app/memory_templates``. Located from
# this file (``backend/app/services/data_dir.py`` -> ``parents[1]`` is
# ``backend/app``).
_TEMPLATES_DIR = Path(__file__).parents[1] / "memory_templates"
_TEMPLATE_NAMES = ("USER.md", "MEMORY.md", "PROJECT.md")


def manifest_path(data_dir: Path) -> Path:
    """Return the path of the manifest inside *data_dir*."""
    return Path(data_dir) / "manifest.json"


def ensure_data_dir(data_dir: Path) -> Path:
    """Create the data directory skeleton and manifest, then return *data_dir*.

    Idempotent: the manifest is written only when it is absent or its schema
    changes, so an existing file keeps its ``created`` value and any unknown
    keys.
    """
    data_dir = Path(data_dir)
    (data_dir / "backups").mkdir(parents=True, exist_ok=True)
    (data_dir / "memory" / "agents").mkdir(parents=True, exist_ok=True)
    (data_dir / "memory" / "projects").mkdir(parents=True, exist_ok=True)
    _ensure_manifest(data_dir)
    _check_templates()
    return data_dir


def _ensure_manifest(data_dir: Path) -> None:
    """Merge the current schema into the manifest, writing only if it changed."""
    path = manifest_path(data_dir)
    existing = _read_manifest(path)
    merged = dict(existing)
    merged.setdefault("created", datetime.now(UTC).isoformat())
    merged.setdefault("app", APP_NAME)
    merged["schema"] = MANIFEST_SCHEMA
    if merged == existing:
        return
    path.write_text(json.dumps(merged, indent=2) + "\n")


def _read_manifest(path: Path) -> dict[str, object]:
    """Return the manifest as a dict, or ``{}`` when absent or unreadable."""
    if not path.exists():
        return {}
    try:
        loaded = json.loads(path.read_text())
    except (OSError, ValueError):
        log.warning("ignoring unreadable manifest: %s", path)
        return {}
    return loaded if isinstance(loaded, dict) else {}


def _check_templates() -> None:
    """Warn about any shipped memory template that is missing."""
    for name in _TEMPLATE_NAMES:
        path = _TEMPLATES_DIR / name
        if not path.is_file():
            log.warning("memory template missing: %s", path)


def adopt_legacy_database(target: Path, legacy: Path) -> bool:
    """Copy *legacy* to *target*, verify the copy, and keep the source.

    A checkout that predates ``data/`` keeps its database at the old
    cwd-relative path (``backend/app.sqlite3``). On first boot the file is
    copied through a temporary ``.adopting`` file, verified by row count, and
    atomically installed at *target*. The legacy file and its ``-wal``/``-shm``
    siblings are never removed.

    Invariant: after any return value, either both the legacy file and a
    complete target exist, or neither does — never a missing legacy with a
    missing or partial target. Returns ``True`` only when the copy was verified
    and installed.

    The caller normally guards with ``target.exists()``; the same checks are
    repeated here so the function is safe to call directly.
    """
    target = Path(target)
    legacy = Path(legacy)

    # Same file: nothing to adopt, and never delete what we were asked to copy.
    if _same_path(target, legacy):
        return False
    if target.exists():
        return False
    if not legacy.exists():
        return False

    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = Path(f"{target}.adopting")
    try:
        _remove_database_files(tmp)  # stale partial copy from an earlier crash
        source_counts = _copy_database(legacy, tmp)
        tmp_counts = _row_counts(tmp)
        if tmp_counts != source_counts:
            raise ValueError(f"row count mismatch: source {source_counts}, target {tmp_counts}")
        tmp.replace(target)
    except Exception:
        log.exception("legacy database adoption failed; keeping %s", legacy)
        _remove_database_files(tmp)
        return False

    log.info("adopted legacy database %s -> %s; original kept", legacy, target)
    return True


def _same_path(a: Path, b: Path) -> bool:
    """Return True when *a* and *b* resolve to the same file."""
    try:
        return a.resolve() == b.resolve()
    except OSError:
        return False


def _copy_database(source_path: Path, target_path: Path) -> tuple[int, int]:
    """Checkpoint *source_path*, copy it to *target_path*, return source counts.

    The WAL is checkpointed into the main file first so nothing is left behind
    in a sidecar, and the copy goes through the SQLite backup API rather than a
    raw file copy, so a live database is never read as a file. The returned
    ``(threads, messages)`` counts are what the copy must reproduce.
    """
    source = sqlite3.connect(source_path)
    try:
        source.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        counts = _connection_row_counts(source)
        dest = sqlite3.connect(target_path)
        try:
            source.backup(dest)
        finally:
            dest.close()
    finally:
        source.close()
    return counts


def _row_counts(path: Path) -> tuple[int, int]:
    """Return the ``(threads, messages)`` row counts of the database at *path*."""
    conn = sqlite3.connect(path)
    try:
        return _connection_row_counts(conn)
    finally:
        conn.close()


def _connection_row_counts(conn: sqlite3.Connection) -> tuple[int, int]:
    return (
        conn.execute("SELECT COUNT(*) FROM threads").fetchone()[0],
        conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0],
    )


def _remove_database_files(path: Path) -> None:
    """Unlink a database file and its ``-wal``/``-shm`` siblings when present."""
    for candidate in (path, Path(f"{path}-wal"), Path(f"{path}-shm")):
        candidate.unlink(missing_ok=True)
