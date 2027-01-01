"""Lazy session notes: one compaction call per finished thread, on a later sweep.

A completed run only sets ``threads.notes_pending``. The sweep runs at startup
and in the background when a run starts, writes at most one ``session_notes``
row per pending thread, and clears the flag. A failed model call leaves the
flag set and moves on to the other threads; storing a note never blocks or
breaks a turn.

Notes are never written to markdown memory files: ``facts`` are candidate
memory lines, and only the note row (with its ``thread_id``) records them.
"""

import json
import logging
import sqlite3
from datetime import UTC, datetime

from app.providers import openrouter
from app.services import app_settings

log = logging.getLogger(__name__)

# Keep the prompt bounded: at most this many recent user/assistant messages.
TRANSCRIPT_LIMIT = 40

NOTE_INSTRUCTION = (
    "Summarize the conversation below. Reply with JSON only, no prose and no"
    ' code fences, shaped exactly like {"summary": "...", "facts": ["..."]}.'
    " summary is a short prose account of the session; facts is a list of"
    " short, self-contained candidate memory lines about the user."
)


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def mark_pending(conn: sqlite3.Connection, thread_id: int) -> None:
    """Mark a finished thread as waiting for a note."""
    conn.execute("UPDATE threads SET notes_pending = 1 WHERE id = ?", (thread_id,))
    conn.commit()


def note_pending_threads(conn: sqlite3.Connection, limit: int = 3) -> list[int]:
    """Return up to *limit* pending threads, oldest first.

    System agents (the OpenCode row) never get a note, so their threads are
    excluded here rather than consuming the batch.
    """
    rows = conn.execute(
        """
        SELECT t.id
        FROM threads t
        JOIN agents a ON a.id = t.agent_id
        WHERE t.notes_pending = 1 AND a.system = 0
        ORDER BY t.id
        LIMIT ?
        """,
        (limit,),
    ).fetchall()
    return [int(row["id"]) for row in rows]


def write_note(
    conn: sqlite3.Connection,
    thread_id: int,
    summary: str,
    facts: list[str],
    model: str,
) -> None:
    """Store one note per thread; a second write replaces the first."""
    conn.execute(
        """
        INSERT INTO session_notes (thread_id, summary, facts, model, created_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(thread_id) DO UPDATE SET
            summary = excluded.summary,
            facts = excluded.facts,
            model = excluded.model,
            created_at = excluded.created_at
        """,
        (thread_id, summary, json.dumps(facts), model, _utc_now()),
    )
    conn.commit()


def _clear_pending(conn: sqlite3.Connection, thread_id: int) -> None:
    conn.execute("UPDATE threads SET notes_pending = 0 WHERE id = ?", (thread_id,))
    conn.commit()


def _transcript(conn: sqlite3.Connection, thread_id: int) -> list[dict[str, str]]:
    """The last few user/assistant rows that are not still streaming.

    ``role='context'`` briefings are machine-generated and must never be
    summarized as something the conversation said.
    """
    rows = conn.execute(
        """
        SELECT role, content
        FROM messages
        WHERE thread_id = ?
          AND role IN ('user', 'assistant')
          AND status != 'streaming'
        ORDER BY id DESC
        LIMIT ?
        """,
        (thread_id, TRANSCRIPT_LIMIT),
    ).fetchall()
    return [
        {"role": str(row["role"]), "content": str(row["content"])}
        for row in reversed(rows)
    ]


def _parse_note(reply: str) -> tuple[str, list[str]]:
    """Parse and validate the model's JSON; anything unusable raises."""
    data = json.loads(reply)
    summary = data["summary"]
    facts = data["facts"]
    if not isinstance(summary, str) or not summary.strip():
        raise ValueError("summary is empty")
    if not isinstance(facts, list) or not all(isinstance(fact, str) for fact in facts):
        raise ValueError("facts is not a list of strings")
    return summary.strip(), [fact.strip() for fact in facts if fact.strip()]


async def sweep_notes(conn: sqlite3.Connection) -> int:
    """Annotate up to three pending threads; return how many notes were written.

    Never raises: each thread fails on its own, leaving its flag set so the next
    sweep retries it. Callers do not need their own guard, though both do.
    """
    written = 0
    try:
        thread_ids = note_pending_threads(conn)
        model = app_settings.get_compaction_model(conn)
        api_key = app_settings.get_openrouter_key(conn)
    except Exception:
        log.exception("session note sweep could not start")
        return 0

    for thread_id in thread_ids:
        try:
            transcript = _transcript(conn, thread_id)
            if not transcript:
                # Nothing summarizable (for example only streaming rows): no
                # note is possible, so stop retrying this thread forever.
                _clear_pending(conn, thread_id)
                continue
            messages = [{"role": "system", "content": NOTE_INSTRUCTION}, *transcript]
            reply = await openrouter.complete(messages, model, api_key=api_key)
            summary, facts = _parse_note(reply)
            write_note(conn, thread_id, summary, facts, model)
            _clear_pending(conn, thread_id)
            written += 1
        except Exception:
            log.exception("session note for thread %s failed", thread_id)
    return written
