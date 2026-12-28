"""Consistent SQLite snapshots taken with ``VACUUM INTO``.

Snapshots are the app's dated copies of its live database. They are produced
from an open read connection, so a busy writer neither blocks the copy nor is
closed by it. Pruning only ever removes this module's own timestamped snapshots
(``app-<timestamp>.sqlite3``, optionally ``-2``, ``-3``, ...); an ``app-*`` file
that does not carry that timestamp is someone else's and is left alone.
"""

from __future__ import annotations

import logging
import re
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

log = logging.getLogger(__name__)

_GLOB = "app-*.sqlite3"
_NAME_FORMAT = "app-%Y-%m-%d-%H%M%S.sqlite3"
_BUSY_TIMEOUT_MS = 5000
# A timestamped name and its same-second collision suffixes, e.g.
# ``app-2026-01-02-030405.sqlite3`` and ``app-2026-01-02-030405-2.sqlite3``.
_NAME_RE = re.compile(r"^(?P<base>app-\d{4}-\d{2}-\d{2}-\d{6})(?:-(?P<n>\d+))?\.sqlite3$")


def snapshot(db_path: Path, backups_dir: Path, keep: int = 5) -> Path:
    """Copy *db_path* into a timestamped file in *backups_dir*, then prune.

    The copy is a consistent ``VACUUM INTO`` snapshot, safe while the source is
    live. A name already taken in the same second gets a ``-2``, ``-3``, ...
    suffix. At most *keep* snapshots remain (never fewer than the new one), and
    only timestamped ``app-*.sqlite3`` snapshots are ever deleted — an ``app-*``
    file without the timestamp is left untouched. Returns the new snapshot's path.
    """
    db_path = Path(db_path)
    backups_dir = Path(backups_dir)
    backups_dir.mkdir(parents=True, exist_ok=True)

    dest = _free_path(backups_dir, datetime.now(UTC).strftime(_NAME_FORMAT))
    conn = sqlite3.connect(db_path)
    try:
        conn.execute(f"PRAGMA busy_timeout={_BUSY_TIMEOUT_MS}")
        conn.execute(f"VACUUM INTO '{_escape(dest)}'")
    finally:
        conn.close()

    _prune(backups_dir, keep, dest)
    log.info("snapshot written: %s", dest)
    return dest


def _free_path(backups_dir: Path, name: str) -> Path:
    """Return *name* in *backups_dir*, adding ``-2``, ``-3``, ... if taken.

    Suffixes only grow within one second (never reuse a freed low number), so
    names keep sorting in creation order even after pruning.
    """
    dest = backups_dir / name
    stem, suffix = dest.stem, dest.suffix
    highest = 1
    for path in backups_dir.glob(_GLOB):
        match = _NAME_RE.match(path.name)
        if match and match.group("base") == stem and match.group("n"):
            highest = max(highest, int(match.group("n")))
    if highest == 1 and not dest.exists():
        return dest
    return backups_dir / f"{stem}-{highest + 1}{suffix}"


def _escape(path: Path) -> str:
    """Escape a filesystem path for a single-quoted SQL literal."""
    return str(path).replace("'", "''")


def _prune(backups_dir: Path, keep: int, dest: Path) -> None:
    """Unlink this module's snapshots beyond the newest *keep*, sparing *dest*.

    Only names matching :data:`_NAME_RE` are snapshots; a file that merely
    starts with ``app-`` (``app-1.sqlite3``, ``app-notes.sqlite3``) is skipped,
    so a user's own file is never deleted and never counts as the newest.
    """
    keep = max(keep, 1)
    existing = sorted(
        (
            path
            for path in backups_dir.glob(_GLOB)
            if path.is_file() and _NAME_RE.match(path.name)
        ),
        key=_sort_key,
    )
    for path in existing[:-keep]:
        if path != dest:
            path.unlink(missing_ok=True)


def _sort_key(path: Path) -> tuple[str, int]:
    """Order names by timestamp, then by numeric collision suffix.

    A bare ``app-<stamp>.sqlite3`` is the first snapshot of its second and a
    ``-2``/``-3`` sibling is later; plain string order would put the suffixed
    names first because ``-`` sorts before ``.``.
    """
    match = _NAME_RE.match(path.name)
    if match is None:
        return (path.name, 0)
    return (match.group("base"), int(match.group("n") or 1))
