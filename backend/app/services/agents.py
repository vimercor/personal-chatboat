"""Agent business logic: CRUD plus the in-use delete guard."""

import sqlite3
from datetime import UTC, datetime

from app.db import next_memory_key
from app.models import Agent, AgentCreate, AgentUpdate


class AgentInUseError(Exception):
    """An agent cannot be deleted while a thread still references it."""


class AgentNotFoundError(Exception):
    """No agent exists with the requested id."""


_AGENT_COLUMNS = (
    "id, name, system_prompt, model, temperature, system, memory_key,"
    " created_at, updated_at"
)


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _get_row(conn: sqlite3.Connection, id: int) -> sqlite3.Row | None:
    return conn.execute(
        f"SELECT {_AGENT_COLUMNS} FROM agents WHERE id = ?", (id,)
    ).fetchone()


def _to_agent(row: sqlite3.Row) -> Agent:
    return Agent(**dict(row))


def list_agents(conn: sqlite3.Connection) -> list[Agent]:
    """Return user-visible agents, oldest first (the seeded default comes first).

    System agents (the hidden OpenCode owner) are internal plumbing and must
    not appear in the agent picker.
    """
    rows = conn.execute(
        f"SELECT {_AGENT_COLUMNS} FROM agents WHERE system = 0 ORDER BY id"
    ).fetchall()
    return [_to_agent(row) for row in rows]


def create_agent(conn: sqlite3.Connection, data: AgentCreate) -> Agent:
    now = _utc_now()
    # Computed against this connection before the insert: the startup backfill
    # never runs again, so an agent created while the server is up would
    # otherwise keep an empty key and never get a memory tool.
    memory_key = next_memory_key(conn, "agents", "name", data.name)
    cursor = conn.execute(
        """
        INSERT INTO agents
            (name, system_prompt, model, temperature, memory_key,
             created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (
            data.name,
            data.system_prompt,
            data.model,
            data.temperature,
            memory_key,
            now,
            now,
        ),
    )
    conn.commit()
    row = _get_row(conn, cursor.lastrowid)
    assert row is not None  # just inserted
    return _to_agent(row)


def update_agent(conn: sqlite3.Connection, id: int, data: AgentUpdate) -> Agent:
    row = _get_row(conn, id)
    if row is None:
        raise AgentNotFoundError(f"Agent {id} does not exist.")

    # Explicit nulls mean "leave unchanged", never write NULL into a
    # NOT NULL column (which would surface as a 500 on update).
    changes = {
        column: value
        for column, value in data.model_dump(exclude_unset=True).items()
        if value is not None
    }
    if changes:
        changes["updated_at"] = _utc_now()
        assignments = ", ".join(f"{column} = ?" for column in changes)
        conn.execute(
            f"UPDATE agents SET {assignments} WHERE id = ?",
            (*changes.values(), id),
        )
        conn.commit()

    row = _get_row(conn, id)
    assert row is not None
    return _to_agent(row)


def delete_agent(conn: sqlite3.Connection, id: int) -> None:
    """Delete an agent, unless a thread still references it.

    Raises ``AgentInUseError`` (no cascade) so no thread is left dangling.
    """
    if _get_row(conn, id) is None:
        raise AgentNotFoundError(f"Agent {id} does not exist.")

    in_use = conn.execute(
        "SELECT COUNT(*) FROM threads WHERE agent_id = ?", (id,)
    ).fetchone()[0]
    if in_use:
        suffix = "" if in_use == 1 else "s"
        raise AgentInUseError(
            f"Cannot delete agent {id}: it is referenced by {in_use} "
            f"thread{suffix}. Delete or reassign those threads first."
        )

    conn.execute("DELETE FROM agents WHERE id = ?", (id,))
    conn.commit()
