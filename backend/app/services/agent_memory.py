"""Read and write the agent's and project's durable Markdown memory.

Memory lives in ``<data_dir>/memory/agents/<memory_key>/`` and
``<data_dir>/memory/projects/<memory_key>/``, beside the database. Reads never
create anything and never follow a symlink; writes go through a sibling
``.tmp`` file and ``os.replace`` so a reader never sees a partial file.

The files are data, not instructions: nothing here interprets them.
"""

from __future__ import annotations

import os
import re
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

MemoryScope = Literal["agent", "project"]

USER_BUDGET_KEY = "memory_budget_user"
MEMORY_BUDGET_KEY = "memory_budget_memory"
AGENT_BUDGET_KEY = "memory_budget_agent"
PROJECT_BUDGET_KEY = "memory_budget_project"
DEFAULT_USER_BUDGET = 1400
DEFAULT_MEMORY_BUDGET = 2200
DEFAULT_PROJECT_BUDGET = 2048

# ``slugify`` + the collision suffix produce lowercase words separated by
# single hyphens; anything else could escape or alias a directory.
_KEY_RE = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
# A bare filename: no separators, no leading dot, no ``..`` component.
_FILENAME_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")

_SCOPE_DIRS = {"agent": "agents", "project": "projects"}

# Shipped, tracked templates: ``backend/app/memory_templates``. Located from
# this file (``backend/app/services/agent_memory.py`` -> ``parents[1]`` is
# ``backend/app``), matching ``services/data_dir.py``.
_TEMPLATES_DIR = Path(__file__).parents[1] / "memory_templates"

TRUNCATION_MARKER = "\n…[truncated at {budget} chars]"


class UnsafeMemoryPathError(Exception):
    """A memory key, filename, or resolved path would leave the memory root."""


def _require_scope(scope: str) -> str:
    try:
        return _SCOPE_DIRS[scope]
    except KeyError:
        raise ValueError(f"unknown memory scope: {scope!r}") from None


def _require_key(memory_key: str) -> None:
    if not isinstance(memory_key, str) or _KEY_RE.fullmatch(memory_key) is None:
        raise UnsafeMemoryPathError(f"unsafe memory key: {memory_key!r}")


def _require_filename(filename: str) -> None:
    if (
        not isinstance(filename, str)
        or _FILENAME_RE.fullmatch(filename) is None
        or ".." in filename
        or filename.startswith(".")
    ):
        raise UnsafeMemoryPathError(f"unsafe memory filename: {filename!r}")


def _scope_root(scope: MemoryScope, data_dir: Path) -> Path:
    """Return ``<data_dir>/memory/<scope>s`` (``agents`` or ``projects``)."""
    plural = _require_scope(scope)
    return Path(data_dir) / "memory" / plural


def _require_direct_child(path: Path, base: Path) -> None:
    """Raise unless *path* resolves to a direct child of *base*.

    Resolving follows any symlink in the chain, so a key directory or parent
    that points outside ``<data_dir>/memory/<scope>s/`` is rejected here.
    """
    resolved_base = base.resolve()
    resolved = path.resolve()
    if resolved.parent != resolved_base or resolved == resolved_base:
        raise UnsafeMemoryPathError(f"{path} escapes {resolved_base}")


def memory_dir(scope: MemoryScope, data_dir: Path, memory_key: str) -> Path:
    """Return ``<data_dir>/memory/<scope>s/<memory_key>`` without creating it."""
    _require_key(memory_key)
    base = _scope_root(scope, data_dir)
    path = base / memory_key
    _require_direct_child(path, base)
    return path


def _memory_file(scope: MemoryScope, data_dir: Path, memory_key: str, filename: str) -> Path:
    _require_filename(filename)
    return memory_dir(scope, data_dir, memory_key) / filename


def _tmp_path(path: Path) -> Path:
    return path.with_name(f"{path.name}.tmp")


def _reject_symlink(path: Path) -> None:
    if path.is_symlink():
        raise UnsafeMemoryPathError(f"refusing to use symlink: {path}")


def _check_target(path: Path, base: Path) -> None:
    """Reject a symlinked target or ``.tmp`` sibling and re-check the parent.

    Called before reading and again after creating directories, because a
    component between the two checks could have been replaced by a symlink.
    """
    _reject_symlink(path)
    _reject_symlink(_tmp_path(path))
    _require_direct_child(path.parent, base)


def _validated_target(
    scope: MemoryScope, data_dir: Path, memory_key: str, filename: str
) -> tuple[Path, Path]:
    """Validate one memory file's path and return ``(path, base)``.

    Rejects a bad key or filename, a symlinked target or ``.tmp`` sibling, and
    a path outside ``<data_dir>/memory/<scope>s``. Creates nothing.
    """
    path = _memory_file(scope, data_dir, memory_key, filename)
    base = _scope_root(scope, data_dir)
    _check_target(path, base)
    return path, base


def _atomic_write(path: Path, data: bytes) -> None:
    tmp = _tmp_path(path)
    tmp.write_bytes(data)
    os.replace(tmp, path)


def read_memory(
    scope: MemoryScope,
    data_dir: Path,
    memory_key: str,
    filename: str,
    budget: int,
) -> str:
    """Return one memory file, truncated to *budget* characters.

    Returns ``""`` when the file does not exist. Never writes and never creates
    directories. Truncation counts characters, never bytes, so an accented or
    emoji character is kept whole, and appends
    ``"\\n…[truncated at N chars]"`` where *N* is *budget*.
    """
    path = _memory_file(scope, data_dir, memory_key, filename)
    _check_target(path, _scope_root(scope, data_dir))
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except FileNotFoundError:
        return ""
    if len(text) <= budget:
        return text
    return text[: max(int(budget), 0)] + TRUNCATION_MARKER.format(budget=int(budget))


def read_memory_exact(
    scope: MemoryScope,
    data_dir: Path,
    memory_key: str,
    filename: str,
) -> str:
    """Return one memory file decoded strictly, for the write path.

    ``read_memory`` replaces invalid bytes so a prompt always receives text,
    but a write must never persist that replacement. Raises
    ``UnicodeDecodeError`` for bytes that are not UTF-8, and
    ``FileNotFoundError`` when the file is absent.
    """
    path = _memory_file(scope, data_dir, memory_key, filename)
    _check_target(path, _scope_root(scope, data_dir))
    return path.read_bytes().decode("utf-8")


def template_budget_line(filename: str) -> str:
    """Return the shipped template's ``# Budget:`` line for *filename*.

    The budget prose lives in the template; the write path copies it into an
    existing header rather than keeping a second copy in code. Raises when the
    template or its budget line is absent, so a missing line is never silent.
    """
    _require_filename(filename)
    text = (_TEMPLATES_DIR / filename).read_text(encoding="utf-8")
    for line in text.splitlines():
        if line.startswith("# Budget:"):
            return line
    raise ValueError(f"template {filename} has no '# Budget:' line")


def template_title_line(filename: str) -> str:
    """Return the shipped template's ``# <filename> — …`` title line.

    The write path reuses it so an existing store stops carrying an older
    template's title. Raises when the template or its title line is absent, so
    a missing line is never silent.
    """
    _require_filename(filename)
    text = (_TEMPLATES_DIR / filename).read_text(encoding="utf-8")
    prefix = f"# {filename} — "
    for line in text.splitlines():
        if line.startswith(prefix):
            return line
    raise ValueError(f"template {filename} has no title line")


def write_memory(
    scope: MemoryScope,
    data_dir: Path,
    memory_key: str,
    filename: str,
    text: str,
) -> Path:
    """Atomically write *text* to one memory file and return its path.

    The published content is exactly *text*, whether the file was absent or
    already existed; templates never enter through this function. Writes go
    through ``<file>.tmp`` + ``os.replace`` and refuse a symlinked target.
    """
    path, base = _validated_target(scope, data_dir, memory_key, filename)
    path.parent.mkdir(parents=True, exist_ok=True)
    # Parents exist now: resolve again in case a component changed meanwhile.
    _check_target(path, base)
    _atomic_write(path, text.encode("utf-8"))
    return path


def seed_memory_file(
    scope: MemoryScope,
    data_dir: Path,
    memory_key: str,
    filename: str,
) -> Path:
    """Create one memory file from its shipped template and return its path.

    This is the only place memory templates reach disk; callers may seed on
    first display of a memory file. Nothing happens when the file already
    exists, so hand-edited bytes are never overwritten. The template is copied
    through ``<file>.tmp`` + ``os.replace``; an absent template raises
    ``FileNotFoundError`` and an unsafe path raises ``UnsafeMemoryPathError``.
    """
    path, base = _validated_target(scope, data_dir, memory_key, filename)
    if path.exists():
        return path
    data = (_TEMPLATES_DIR / filename).read_bytes()
    path.parent.mkdir(parents=True, exist_ok=True)
    # Parents exist now: resolve again in case a component changed meanwhile.
    _check_target(path, base)
    _atomic_write(path, data)
    return path


def _read_budget(conn: sqlite3.Connection, key: str) -> int | None:
    """Return the stored positive budget for *key*, or ``None`` when unusable."""
    row = conn.execute("SELECT value FROM app_settings WHERE key = ?", (key,)).fetchone()
    if row is None:
        return None
    try:
        value = int(row[0])
    except (TypeError, ValueError):
        return None
    return value if value > 0 else None


def _stored_budget(conn: sqlite3.Connection, key: str, default: int) -> int:
    value = _read_budget(conn, key)
    return default if value is None else value


def get_budgets(conn: sqlite3.Connection) -> tuple[int, int, int]:
    """Return ``(user, memory, project)`` character budgets, one per file.

    ``memory_budget_agent`` is only a fallback for ``memory_budget_user``.
    """
    user = _read_budget(conn, USER_BUDGET_KEY)
    if user is None:
        user = _read_budget(conn, AGENT_BUDGET_KEY)
    if user is None:
        user = DEFAULT_USER_BUDGET
    return (
        user,
        _stored_budget(conn, MEMORY_BUDGET_KEY, DEFAULT_MEMORY_BUDGET),
        _stored_budget(conn, PROJECT_BUDGET_KEY, DEFAULT_PROJECT_BUDGET),
    )


def _require_positive_int(name: str, value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{name} must be a positive integer; got {value!r}")
    return value


def _set(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)"
        " ON CONFLICT(key) DO UPDATE SET value = excluded.value,"
        " updated_at = excluded.updated_at",
        (key, value, datetime.now(UTC).isoformat()),
    )


def set_budgets(conn: sqlite3.Connection, agent_bytes: int, project_bytes: int) -> tuple[int, int]:
    """Persist the USER fallback and project budgets and return them."""
    agent = _require_positive_int("agent_bytes", agent_bytes)
    project = _require_positive_int("project_bytes", project_bytes)
    _set(conn, AGENT_BUDGET_KEY, str(agent))
    _set(conn, PROJECT_BUDGET_KEY, str(project))
    conn.commit()
    return agent, project
