"""Lazy memory sweep: review a finished thread and update memory.

A run only leaves messages behind. In the background when a run starts, the
sweep picks the most recently active thread that has messages it has not seen,
asks the compaction model for ``memory`` tool operations, and applies them
through :func:`app.services.memory_tool.execute`. One call per idle thread,
never per turn; a failure is logged and never blocks the run.
"""

import json
import logging
import sqlite3
from pathlib import Path

from app.providers import openrouter
from app.services import app_settings
from app.services.agent_memory import get_budgets, read_memory
from app.services.memory_tool import execute

log = logging.getLogger(__name__)

SWEEP_LIMIT = 1

# Keep the prompt bounded: at most this many messages, each this long.
SWEEP_TRANSCRIPT_LIMIT = 40
SWEEP_MESSAGE_CHARS = 4000

SWEEP_INSTRUCTION = (
    "You are reviewing a finished conversation to update the assistant's"
    " memory. Reply with JSON only, no prose and no code fences, shaped exactly"
    ' like {"user": [...], "memory": [...]}. Each list holds operations on one'
    ' store: {"action": "add", "content": "..."} adds a line,'
    ' {"action": "patch", "old_text": "...", "content": "..."} replaces the'
    " part of one line that contains old_text, and"
    ' {"action": "remove", "old_text": "..."} deletes the line that contains'
    " it. Use an empty list when a store needs nothing.\n\n"
    "user is what is true about the person: who they are, the people in their"
    " life, health, goals, preferences, how they like to be spoken to. Write it"
    " in the third person. memory is the assistant's own notes: what works with"
    " this person, what to avoid, their current circumstances dated like"
    " 2026-12-29: ..., and the technical ground they share — the project, its"
    " conventions, the problem they are on, what they tried and what fixed it."
    " Write it in the first person.\n\n"
    "Save only what the conversation states. Do not guess, do not diagnose, and"
    " do not record the assistant's own suggestions as facts about the person."
    " Do not add a line that is already in the store; patch or remove the"
    " existing one instead. Replace a circumstance when it changes and remove"
    " it once it stops being true. Skip one-off questions and trivia. If a"
    " store is close to its budget, prefer patching or removing over adding."
)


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


def _transcript(
    conn: sqlite3.Connection, thread_id: int, after_id: int
) -> list[dict[str, object]]:
    """The complete user/assistant rows to review, oldest first.

    A thread the sweep has never seen starts from its newest messages: after
    the upgrade every marker is 0, and reading a long thread from its oldest
    end would defer exactly the conversation the sweep exists to catch. Once
    the marker is set, only newer messages are read, so nothing new is
    skipped.

    ``role='context'`` briefings are machine-generated and must never be
    summarized as something the conversation said, and a row still streaming
    is not finished.
    """
    order = "DESC" if after_id == 0 else "ASC"
    rows = conn.execute(
        f"""
        SELECT id, role, content
        FROM messages
        WHERE thread_id = ?
          AND id > ?
          AND role IN ('user', 'assistant')
          AND status = 'complete'
        ORDER BY id {order}
        LIMIT ?
        """,
        (thread_id, after_id, SWEEP_TRANSCRIPT_LIMIT),
    ).fetchall()
    if order == "DESC":
        rows = list(reversed(rows))
    return [
        {
            "id": int(row["id"]),
            "role": str(row["role"]),
            "content": str(row["content"])[:SWEEP_MESSAGE_CHARS],
        }
        for row in rows
    ]


def _store_texts(
    conn: sqlite3.Connection, thread_id: int, data_dir: Path
) -> tuple[str, str, int, int]:
    """Return ``(user_text, memory_text, user_budget, memory_budget)``."""
    row = conn.execute(
        "SELECT a.memory_key FROM threads t JOIN agents a ON a.id = t.agent_id"
        " WHERE t.id = ?",
        (thread_id,),
    ).fetchone()
    memory_key = str(row["memory_key"])
    user_budget, memory_budget, _project_budget = get_budgets(conn)
    return (
        read_memory("agent", data_dir, memory_key, "USER.md", user_budget),
        read_memory("agent", data_dir, memory_key, "MEMORY.md", memory_budget),
        user_budget,
        memory_budget,
    )


def _prompt(
    user_text: str,
    memory_text: str,
    user_budget: int,
    memory_budget: int,
    transcript: list[dict[str, object]],
) -> list[dict[str, str]]:
    """One instruction plus the stores and the conversation to review."""
    body = "\n".join(f"{row['role']}: {row['content']}" for row in transcript)
    return [
        {"role": "system", "content": SWEEP_INSTRUCTION},
        {
            "role": "user",
            "content": (
                f"USER.md ({user_budget} characters max):\n"
                f"{user_text or '(empty)'}\n\n"
                f"MEMORY.md ({memory_budget} characters max):\n"
                f"{memory_text or '(empty)'}\n\n"
                f"Conversation:\n{body}"
            ),
        },
    ]


def _parse_sweep(reply: str) -> dict[str, list[dict]]:
    """Parse and validate the model's JSON; anything unusable raises."""
    data = json.loads(reply)
    if not isinstance(data, dict):
        raise ValueError("reply is not a JSON object")
    parsed: dict[str, list[dict]] = {}
    for target in ("user", "memory"):
        operations = data.get(target, [])
        if not isinstance(operations, list) or not all(
            isinstance(operation, dict) for operation in operations
        ):
            raise ValueError(f"{target} is not a list of operations")
        parsed[target] = operations
    return parsed


async def sweep_memory(
    conn: sqlite3.Connection, data_dir: Path, limit: int = SWEEP_LIMIT
) -> int:
    """Sweep up to *limit* threads; return how many were swept.

    Never raises: each thread fails on its own, so the caller's turn goes on.
    A provider failure leaves the marker untouched so the next sweep retries;
    an unusable reply, or a batch the tool rejects, is logged and the marker
    advances, so a bad reply cannot cost a call on every run.
    """
    swept = 0
    try:
        thread_ids = pending_threads(conn, limit)
        model = app_settings.get_compaction_model(conn)
        api_key = app_settings.get_openrouter_key(conn)
    except Exception:
        log.exception("memory sweep could not start")
        return 0

    for thread_id in thread_ids:
        try:
            row = conn.execute(
                "SELECT memory_swept_message_id FROM threads WHERE id = ?",
                (thread_id,),
            ).fetchone()
            after = int(row["memory_swept_message_id"])
            transcript = _transcript(conn, thread_id, after)
            if not transcript:
                continue
            newest = max(int(row["id"]) for row in transcript)
            user_text, memory_text, user_budget, memory_budget = _store_texts(
                conn, thread_id, data_dir
            )
            messages = _prompt(
                user_text, memory_text, user_budget, memory_budget, transcript
            )
            reply = await openrouter.complete(messages, model, api_key=api_key)
        except Exception:
            log.exception("memory sweep for thread %s failed", thread_id)
            continue

        try:
            operations = _parse_sweep(reply)
        except Exception:
            log.exception("memory sweep reply for thread %s was unusable", thread_id)
            mark_swept(conn, thread_id, newest)
            continue

        try:
            for target in ("user", "memory"):
                if not operations[target]:
                    continue
                result = json.loads(
                    execute(
                        conn,
                        thread_id,
                        data_dir,
                        json.dumps(
                            {"target": target, "operations": operations[target]}
                        ),
                    )
                )
                if not result.get("success"):
                    log.warning(
                        "memory sweep for thread %s dropped %s: %s",
                        thread_id,
                        target,
                        result.get("error"),
                    )
        except Exception:
            # A crash here is a bug, not an unusable reply: leave the marker so
            # the next sweep retries instead of skipping these messages forever.
            log.exception("memory sweep for thread %s could not apply", thread_id)
            continue

        mark_swept(conn, thread_id, newest)
        swept += 1
    return swept
