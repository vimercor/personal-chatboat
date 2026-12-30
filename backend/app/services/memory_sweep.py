"""Lazy memory sweep: review a finished thread and update memory.

A run only leaves messages behind. Before a thread's next run, the sweep picks
the most recently active thread that has messages it has not seen, asks the
compaction model for ``memory`` tool operations, and applies them through
:func:`app.services.memory_tool.execute`. One call per idle thread, never per
turn; a failure is logged and never blocks the run.
"""

import sqlite3

SWEEP_LIMIT = 1


def pending_threads(conn: sqlite3.Connection, limit: int = SWEEP_LIMIT) -> list[int]:
    """Return up to *limit* thread ids with messages the sweep has not seen.

    Most recently active first, so the thread the user just left is swept
    before older ones. System agents and agents without a memory key are
    excluded: they have no store to write.
    """
    rows = conn.execute(
        """
        SELECT t.id, MAX(m.id) AS newest
        FROM threads t
        JOIN agents a ON a.id = t.agent_id
        JOIN messages m ON m.thread_id = t.id
        WHERE a.system = 0
          AND a.memory_key != ''
          AND m.role IN ('user', 'assistant')
          AND m.status = 'complete'
          AND m.id > t.memory_swept_message_id
        GROUP BY t.id
        ORDER BY newest DESC
        LIMIT ?
        """,
        (limit,),
    ).fetchall()
    return [int(row["id"]) for row in rows]


def mark_swept(conn: sqlite3.Connection, thread_id: int, message_id: int) -> None:
    """Record the newest message the sweep has seen for one thread."""
    conn.execute(
        "UPDATE threads SET memory_swept_message_id = ? WHERE id = ?",
        (message_id, thread_id),
    )
    conn.commit()
