"""SQLite access: schema creation, default-agent seed, and the FastAPI dependency."""

import sqlite3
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

CREATE TABLE IF NOT EXISTS threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id INTEGER NOT NULL REFERENCES agents(id),
    title TEXT NOT NULL,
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

CREATE INDEX IF NOT EXISTS idx_threads_agent ON threads(agent_id);
CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id);
CREATE INDEX IF NOT EXISTS idx_tool_calls_thread ON opencode_tool_calls(thread_id);
CREATE INDEX IF NOT EXISTS idx_permissions_thread ON opencode_permissions(thread_id);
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


def init_db(path: Path) -> None:
    """Create the schema and seed the default agent on first launch. Idempotent."""
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, check_same_thread=False)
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


def set_db_path(path: Path) -> None:
    """Point the request-scoped connection dependency at *path*."""
    global _db_path
    _db_path = path


def get_db() -> Iterator[sqlite3.Connection]:
    """FastAPI dependency yielding a connection for one request."""
    path = _db_path or settings.database_path
    init_db(path)  # idempotent; also covers a deleted/recreated DB file
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    try:
        yield conn
    finally:
        conn.close()
