"""SQLite access: schema creation, default-agent seed, and the FastAPI dependency."""

import sqlite3
import threading
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path

from app.config import settings

SCHEMA = """
CREATE TABLE IF NOT EXISTS agents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    system_prompt TEXT NOT NULL,
    model TEXT NOT NULL,
    temperature REAL NOT NULL DEFAULT 0.7,
    system INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_opened_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    parent_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id INTEGER NOT NULL REFERENCES agents(id),
    title TEXT NOT NULL,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS opencode_threads (
    thread_id INTEGER PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL UNIQUE,
    agent TEXT NOT NULL,
    workspace TEXT NOT NULL,
    model TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL REFERENCES threads(id),
    role TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (
        status IN ('streaming', 'complete', 'interrupted', 'failed')
    ),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS opencode_tool_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    tool_call_id TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running', 'success', 'failed')),
    input TEXT,
    output TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (thread_id, tool_call_id)
);

CREATE TABLE IF NOT EXISTS opencode_permissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    action TEXT NOT NULL,
    resources TEXT,
    message TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'resolved')),
    decision TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (thread_id, request_id)
);

CREATE TABLE IF NOT EXISTS opencode_forms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    form_id TEXT NOT NULL,
    title TEXT NOT NULL,
    fields TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'resolved', 'cancelled')),
    answer TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (thread_id, form_id)
);

CREATE TABLE IF NOT EXISTS opencode_usage (
    thread_id INTEGER PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    cost REAL,
    tokens TEXT,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS opencode_messages (
    local_message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    remote_message_id TEXT NOT NULL,
    role TEXT NOT NULL,
    UNIQUE (thread_id, remote_message_id)
);

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_name
    ON folders(project_id, name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_folders_project ON folders(project_id);
CREATE INDEX IF NOT EXISTS idx_threads_agent ON threads(agent_id);
CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id);
CREATE INDEX IF NOT EXISTS idx_tool_calls_thread ON opencode_tool_calls(thread_id);
CREATE INDEX IF NOT EXISTS idx_permissions_thread ON opencode_permissions(thread_id);
CREATE INDEX IF NOT EXISTS idx_forms_thread ON opencode_forms(thread_id);
CREATE INDEX IF NOT EXISTS idx_opencode_messages_thread ON opencode_messages(thread_id);
"""

DEFAULT_AGENT_NAME = "Assistant"
DEFAULT_AGENT_SYSTEM_PROMPT = "You are a helpful assistant. Be clear, concise, and kind."
DEFAULT_AGENT_TEMPERATURE = 0.7


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _migrate(conn: sqlite3.Connection) -> None:
    """Additive migrations for databases created before a column existed."""
    columns = {row[1] for row in conn.execute("PRAGMA table_info(agents)")}
    if "system" not in columns:
        conn.execute("ALTER TABLE agents ADD COLUMN system INTEGER NOT NULL DEFAULT 0")
    opencode_columns = {row[1] for row in conn.execute("PRAGMA table_info(opencode_threads)")}
    if "model" not in opencode_columns:
        conn.execute("ALTER TABLE opencode_threads ADD COLUMN model TEXT")
    thread_columns = {row[1] for row in conn.execute("PRAGMA table_info(threads)")}
    if "project_id" not in thread_columns:
        conn.execute(
            "ALTER TABLE threads ADD COLUMN project_id INTEGER"
            " REFERENCES projects(id) ON DELETE SET NULL"
        )
    if "folder_id" not in thread_columns:
        conn.execute(
            "ALTER TABLE threads ADD COLUMN folder_id INTEGER"
            " REFERENCES folders(id) ON DELETE SET NULL"
        )
    # Created after the column exists: SCHEMA runs before this migration on
    # databases from older releases.
    conn.execute("CREATE INDEX IF NOT EXISTS idx_threads_project ON threads(project_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_threads_folder ON threads(folder_id)")
    _backfill_projects(conn)


def _backfill_projects(conn: sqlite3.Connection) -> None:
    """Create projects for existing OpenCode workspaces and link their threads.

    Idempotent: only threads with no project are considered, and projects are
    matched by their canonical path.
    """
    rows = conn.execute(
        """
        SELECT ot.workspace AS workspace, MIN(ot.created_at) AS created_at
        FROM opencode_threads ot
        JOIN threads t ON t.id = ot.thread_id
        WHERE t.project_id IS NULL
        GROUP BY ot.workspace
        """
    ).fetchall()
    for row in rows:
        workspace = str(row["workspace"])
        name = Path(workspace).name or workspace
        conn.execute(
            "INSERT OR IGNORE INTO projects (name, path, created_at, last_opened_at)"
            " VALUES (?, ?, ?, ?)",
            (name, workspace, row["created_at"], row["created_at"]),
        )
        project = conn.execute(
            "SELECT id FROM projects WHERE path = ?", (workspace,)
        ).fetchone()
        if project is None:
            continue
        conn.execute(
            """
            UPDATE threads SET project_id = ?
            WHERE id IN (SELECT thread_id FROM opencode_threads WHERE workspace = ?)
            """,
            (project["id"], workspace),
        )


def init_db(path: Path) -> None:
    """Create the schema and seed the default agent on first launch. Idempotent."""
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(SCHEMA)
        _migrate(conn)

        # Seed only when empty: a user-deleted default agent stays deleted.
        if conn.execute("SELECT COUNT(*) FROM agents").fetchone()[0] == 0:
            now = _utc_now()
            conn.execute(
                """
                INSERT INTO agents
                    (name, system_prompt, model, temperature, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    DEFAULT_AGENT_NAME,
                    DEFAULT_AGENT_SYSTEM_PROMPT,
                    settings.default_model,
                    DEFAULT_AGENT_TEMPERATURE,
                    now,
                    now,
                ),
            )
        conn.commit()
    finally:
        conn.close()


_db_path: Path | None = None
_initialized_paths: set[Path] = set()
_init_lock = threading.Lock()


def set_db_path(path: Path) -> None:
    """Point the request-scoped connection dependency at *path*."""
    global _db_path
    _db_path = path


def ensure_initialized(path: Path) -> None:
    """Run :func:`init_db` once per path, re-initializing a deleted file.

    ``get_db`` would otherwise replay the full schema/migration script on
    every request. The ``exists`` check keeps the old guarantee that a
    deleted-and-recreated database file is set up again.
    """
    if path in _initialized_paths and path.exists():
        return
    with _init_lock:
        if path not in _initialized_paths or not path.exists():
            init_db(path)
            _initialized_paths.add(path)


def get_db() -> Iterator[sqlite3.Connection]:
    """FastAPI dependency yielding a connection for one request."""
    path = _db_path or settings.database_path
    ensure_initialized(path)
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    try:
        yield conn
    finally:
        conn.close()
