"""SQLite access: schema creation, default-agent seed, and the FastAPI dependency."""

import json
import re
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
    -- Memory directory name. Immutable after creation: renaming the agent must
    -- not move its memory, and nothing may recompute this column later.
    memory_key TEXT NOT NULL DEFAULT '',
    guardrails TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    -- Memory directory name, immutable after creation for the same reason as
    -- agents.memory_key.
    memory_key TEXT NOT NULL DEFAULT '',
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
    source TEXT NOT NULL DEFAULT 'chat',
    notes_pending INTEGER NOT NULL DEFAULT 0,
    memory_swept_message_id INTEGER NOT NULL DEFAULT 0,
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
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    first_token_ms INTEGER,
    duration_ms INTEGER
);

-- One lazy compaction note per thread. ``facts`` is JSON text (a list of
-- strings); the unique thread_id lets a re-annotation upsert in place.
CREATE TABLE IF NOT EXISTS session_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL UNIQUE REFERENCES threads(id) ON DELETE CASCADE,
    summary TEXT NOT NULL,
    facts TEXT NOT NULL,
    model TEXT NOT NULL,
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

CREATE TABLE IF NOT EXISTS opencode_subagents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    child_session_id TEXT NOT NULL,
    agent TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('running', 'success', 'failed', 'interrupted')),
    calls TEXT NOT NULL DEFAULT '[]',
    started_at TEXT NOT NULL,
    ended_at TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE (thread_id, child_session_id)
);

-- Normalized child tool calls. Legacy rows kept their calls in
-- opencode_subagents.calls JSON; that column stays for compatibility and is
-- migrated into this table on init (and lazily when a fixture writes it).
CREATE TABLE IF NOT EXISTS opencode_subagent_tool_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    child_session_id TEXT NOT NULL,
    tool_call_id TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    input TEXT,
    output TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (thread_id, child_session_id, tool_call_id)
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
CREATE INDEX IF NOT EXISTS idx_subagents_thread ON opencode_subagents(thread_id);
CREATE INDEX IF NOT EXISTS idx_subagent_tool_calls_thread
    ON opencode_subagent_tool_calls(thread_id, child_session_id);
CREATE INDEX IF NOT EXISTS idx_permissions_thread ON opencode_permissions(thread_id);
CREATE INDEX IF NOT EXISTS idx_forms_thread ON opencode_forms(thread_id);
CREATE INDEX IF NOT EXISTS idx_opencode_messages_thread ON opencode_messages(thread_id);

-- Recall indexes: whole-word search and substring search over message content.
-- Both are external-content tables, so the index stores postings only and the
-- column values are read back from messages. role='context' rows (session
-- briefings) are searchable by neither.
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    content,
    content='messages',
    content_rowid='id'
);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts_trigram USING fts5(
    content,
    content='messages',
    content_rowid='id',
    tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages
WHEN new.role != 'context'
BEGIN
    INSERT INTO messages_fts(rowid, content) VALUES (new.id, new.content);
END;

CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages
WHEN old.role != 'context'
BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, content)
    VALUES ('delete', old.id, old.content);
END;

-- No WHEN clause: each statement decides for itself. A single clause on the
-- trigger would fire both statements on user -> context and wrongly index the
-- new context row; this way the old posting is removed and nothing is added.
CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages
BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, content)
    SELECT 'delete', old.id, old.content WHERE old.role != 'context';
    INSERT INTO messages_fts(rowid, content)
    SELECT new.id, new.content WHERE new.role != 'context';
END;

CREATE TRIGGER IF NOT EXISTS messages_tri_ai AFTER INSERT ON messages
WHEN new.role != 'context'
BEGIN
    INSERT INTO messages_fts_trigram(rowid, content) VALUES (new.id, new.content);
END;

CREATE TRIGGER IF NOT EXISTS messages_tri_ad AFTER DELETE ON messages
WHEN old.role != 'context'
BEGIN
    INSERT INTO messages_fts_trigram(messages_fts_trigram, rowid, content)
    VALUES ('delete', old.id, old.content);
END;

CREATE TRIGGER IF NOT EXISTS messages_tri_au AFTER UPDATE ON messages
BEGIN
    INSERT INTO messages_fts_trigram(messages_fts_trigram, rowid, content)
    SELECT 'delete', old.id, old.content WHERE old.role != 'context';
    INSERT INTO messages_fts_trigram(rowid, content)
    SELECT new.id, new.content WHERE new.role != 'context';
END;
"""

DEFAULT_AGENT_NAME = "Assistant"
DEFAULT_AGENT_SYSTEM_PROMPT = "You are a helpful assistant. Be clear, concise, and kind."
DEFAULT_AGENT_TEMPERATURE = 0.7
DEFAULT_AGENT_MEMORY_KEY = "assistant"


def slugify(value: str) -> str:
    """Turn a name or path into a filesystem-safe memory key.

    Pure: no I/O, no lookups; uniqueness is :func:`backfill_memory_keys`' job.
    """
    return re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-") or "root"


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def rebuild_messages_fts(conn: sqlite3.Connection) -> None:
    """Re-derive both FTS indexes from ``messages`` and drop context rows.

    Idempotent: FTS5's ``rebuild`` command discards the index and re-reads the
    content table, so two calls in a row leave the same index behind.
    """
    conn.execute("INSERT INTO messages_fts(messages_fts) VALUES('rebuild')")
    conn.execute(
        "INSERT INTO messages_fts_trigram(messages_fts_trigram) VALUES('rebuild')"
    )
    # 'rebuild' indexes every content row, including briefings; the triggers
    # alone keep role='context' out, so the rebuild must purge them itself.
    for table in ("messages_fts", "messages_fts_trigram"):
        conn.execute(
            f"DELETE FROM {table} WHERE rowid IN"
            " (SELECT id FROM messages WHERE role = 'context')"
        )


def _rebuild_messages_fts_if_empty(conn: sqlite3.Connection) -> None:
    """Populate the indexes when a live database's messages predate them.

    ``SCHEMA`` creates the FTS tables empty on an upgraded database, so without
    this they would stay empty until a manual rebuild and recall would return
    nothing. FTS tables are external-content, so counting their rows counts
    *content* rows rather than index entries; the ``_docsize`` shadow table has
    one row per indexed document and is the reliable emptiness check.
    """
    required = {
        "messages",
        "messages_fts",
        "messages_fts_trigram",
        "messages_fts_docsize",
        "messages_fts_trigram_docsize",
    }
    present = {
        row[0]
        for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table'"
            " AND name IN (?, ?, ?, ?, ?)",
            tuple(sorted(required)),
        )
    }
    if present != required:
        return
    indexable = conn.execute(
        "SELECT COUNT(*) FROM messages WHERE role != 'context'"
    ).fetchone()[0]
    if not indexable:
        return
    indexed = [
        conn.execute(f"SELECT COUNT(*) FROM {shadow}").fetchone()[0]
        for shadow in ("messages_fts_docsize", "messages_fts_trigram_docsize")
    ]
    if 0 in indexed:
        rebuild_messages_fts(conn)


def _migrate(conn: sqlite3.Connection) -> None:
    """Additive migrations for databases created before a column existed."""
    columns = {row[1] for row in conn.execute("PRAGMA table_info(agents)")}
    if "system" not in columns:
        conn.execute("ALTER TABLE agents ADD COLUMN system INTEGER NOT NULL DEFAULT 0")
    if "memory_key" not in columns:
        conn.execute("ALTER TABLE agents ADD COLUMN memory_key TEXT NOT NULL DEFAULT ''")
    if "guardrails" not in columns:
        conn.execute("ALTER TABLE agents ADD COLUMN guardrails TEXT NOT NULL DEFAULT ''")
    message_columns = {row[1] for row in conn.execute("PRAGMA table_info(messages)")}
    for column, column_type in (
        ("started_at", "TEXT"),
        ("finished_at", "TEXT"),
        ("first_token_ms", "INTEGER"),
        ("duration_ms", "INTEGER"),
    ):
        if message_columns and column not in message_columns:
            conn.execute(f"ALTER TABLE messages ADD COLUMN {column} {column_type}")
    project_columns = {row[1] for row in conn.execute("PRAGMA table_info(projects)")}
    if "memory_key" not in project_columns:
        conn.execute("ALTER TABLE projects ADD COLUMN memory_key TEXT NOT NULL DEFAULT ''")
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
    if "source" not in thread_columns:
        conn.execute("ALTER TABLE threads ADD COLUMN source TEXT NOT NULL DEFAULT 'chat'")
    if "notes_pending" not in thread_columns:
        conn.execute(
            "ALTER TABLE threads ADD COLUMN notes_pending INTEGER NOT NULL DEFAULT 0"
        )
    if "memory_swept_message_id" not in thread_columns:
        conn.execute(
            "ALTER TABLE threads ADD COLUMN memory_swept_message_id"
            " INTEGER NOT NULL DEFAULT 0"
        )
    # Created after the column exists: SCHEMA runs before this migration on
    # databases from older releases.
    conn.execute("CREATE INDEX IF NOT EXISTS idx_threads_project ON threads(project_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_threads_folder ON threads(folder_id)")
    _backfill_projects(conn)
    backfill_memory_keys(conn)
    _backfill_subagent_tool_calls(conn)
    _rebuild_messages_fts_if_empty(conn)


def _backfill_subagent_tool_calls(conn: sqlite3.Connection) -> None:
    """Copy legacy ``opencode_subagents.calls`` JSON lists into normalized rows.

    Idempotent: ``ON CONFLICT DO NOTHING`` preserves rows that already exist,
    and children that already have normalized rows are skipped so the
    normalized table stays authoritative. Malformed JSON is ignored rather
    than failing startup; the legacy column is left untouched.
    """
    tables = {
        row[0]
        for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table'"
        )
    }
    if not {"opencode_subagents", "opencode_subagent_tool_calls"} <= tables:
        return
    rows = conn.execute(
        """
        SELECT s.thread_id, s.child_session_id, s.calls, s.started_at, s.updated_at
        FROM opencode_subagents s
        WHERE s.calls IS NOT NULL AND s.calls NOT IN ('', '[]')
          AND NOT EXISTS (
              SELECT 1 FROM opencode_subagent_tool_calls c
              WHERE c.thread_id = s.thread_id
                AND c.child_session_id = s.child_session_id
          )
        """
    ).fetchall()
    for row in rows:
        try:
            calls = json.loads(row["calls"])
        except (TypeError, ValueError):
            continue
        if not isinstance(calls, list):
            continue
        created_fallback = str(row["started_at"] or "")
        updated_fallback = str(row["updated_at"] or created_fallback)
        for item in calls:
            if not isinstance(item, dict) or item.get("id") is None:
                continue
            created_at = item.get("created_at") or created_fallback
            updated_at = item.get("updated_at") or updated_fallback
            conn.execute(
                """
                INSERT INTO opencode_subagent_tool_calls
                    (thread_id, child_session_id, tool_call_id, name, status,
                     input, output, error, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(thread_id, child_session_id, tool_call_id)
                DO NOTHING
                """,
                (
                    row["thread_id"],
                    row["child_session_id"],
                    str(item["id"]),
                    str(item.get("name") or "tool"),
                    str(item.get("status") or "running"),
                    _json_dumps_optional(item.get("input")),
                    _json_dumps_optional(item.get("output")),
                    _json_dumps_optional(item.get("error")),
                    str(created_at),
                    str(updated_at),
                ),
            )


def _json_dumps_optional(value: object) -> str | None:
    return None if value is None else json.dumps(value)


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


def next_memory_key(
    conn: sqlite3.Connection, table: str, source_column: str, source: str
) -> str:
    """Return the first free memory key for ``source`` in ``table``.

    The rule is :func:`backfill_memory_keys`': slugify the source, then add
    ``-2``, ``-3``, ... while the candidate is already taken in that table, so
    two agents or projects never share a memory directory. ``source_column``
    names the column the backfill reads; callers pass it to make both paths
    derive keys the same way.
    """
    base = slugify(str(source))
    taken = {
        row[0]
        for row in conn.execute(
            f"SELECT memory_key FROM {table} WHERE memory_key != ''"
        )
    }
    key = base
    suffix = 2
    while key in taken:
        key = f"{base}-{suffix}"
        suffix += 1
    return key


def backfill_memory_keys(conn: sqlite3.Connection) -> None:
    """Derive memory keys for rows that do not have one yet.

    Only rows with an empty/NULL ``memory_key`` are considered, which makes this
    idempotent and keeps an existing key stable across renames. Keys are made
    unique per table: a duplicate slug gets ``-2``, ``-3``, ... in ascending
    ``id`` order, so two agents or projects never share a memory directory.
    """
    for table, source_column in (("agents", "name"), ("projects", "path")):
        rows = conn.execute(
            f"SELECT id, {source_column}, memory_key FROM {table} ORDER BY id"
        ).fetchall()
        for row_id, source, memory_key in rows:
            if memory_key:
                continue
            key = next_memory_key(conn, table, source_column, str(source))
            conn.execute(
                f"UPDATE {table} SET memory_key = ? WHERE id = ?", (key, row_id)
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
                    (name, system_prompt, model, temperature, memory_key,
                     created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    DEFAULT_AGENT_NAME,
                    DEFAULT_AGENT_SYSTEM_PROMPT,
                    settings.default_model,
                    DEFAULT_AGENT_TEMPERATURE,
                    DEFAULT_AGENT_MEMORY_KEY,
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


def connect_to(path: Path) -> sqlite3.Connection:
    """Open a configured connection to *path*; the caller closes it."""
    ensure_initialized(path)
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def get_db() -> Iterator[sqlite3.Connection]:
    """FastAPI dependency yielding a connection for one request."""
    conn = connect_to(_db_path or settings.database_path)
    try:
        yield conn
    finally:
        conn.close()
