"""Follow-up prompt suggestions for completed assistant turns."""

import json
import sqlite3

from app.models import Thread
from app.providers import openrouter
from app.services import app_settings
from app.services import threads as threads_service

MAX_SUGGESTIONS = 3
MAX_SUGGESTION_CHARS = 120
CONTEXT_MESSAGES = 6

SUGGESTION_PROMPT = (
    "You suggest follow-up prompts in a conversation. Return only a JSON array"
    f" of up to {MAX_SUGGESTIONS} short, distinct follow-up prompts the user"
    f" might ask next. Each prompt must be under {MAX_SUGGESTION_CHARS}"
    " characters. No numbering and no markdown."
)


class SuggestionsUnavailableError(Exception):
    """Suggestions could not be generated because the provider is unavailable."""


def parse_suggestions(reply: str) -> list[str]:
    """Extract cleaned follow-up suggestions from a model reply.

    Accepts a plain JSON array, or the first JSON array slice inside a fenced
    block or surrounding prose. Non-list/non-JSON replies yield an empty list.
    """
    text = (reply or "").strip()
    if not text:
        return []

    data: object
    try:
        data = json.loads(text)
    except (ValueError, TypeError):
        start = text.find("[")
        if start == -1:
            return []
        try:
            data, _ = json.JSONDecoder().raw_decode(text, start)
        except ValueError:
            return []

    if not isinstance(data, list):
        return []

    seen: set[str] = set()
    suggestions: list[str] = []
    for entry in data:
        if not isinstance(entry, str):
            continue
        cleaned = entry.strip()[:MAX_SUGGESTION_CHARS].strip()
        if not cleaned:
            continue
        key = cleaned.casefold()
        if key in seen:
            continue
        seen.add(key)
        suggestions.append(cleaned)
        if len(suggestions) >= MAX_SUGGESTIONS:
            break
    return suggestions


def _model_for_thread(conn: sqlite3.Connection, thread: Thread) -> str:
    configured = app_settings.get_suggestions_model(conn).strip()
    if configured and not configured.startswith("opencode/"):
        return configured
    row = conn.execute(
        "SELECT model FROM agents WHERE id = ?", (thread.agent_id,)
    ).fetchone()
    agent_model = (
        str(row["model"]).strip()
        if row is not None and row["model"] is not None
        else ""
    )
    if agent_model and not agent_model.startswith("opencode/"):
        return agent_model
    return app_settings.get_compaction_model(conn)


async def generate(conn: sqlite3.Connection, thread_id: int) -> list[str]:
    """Generate up to three follow-up prompts for a thread's latest turn.

    Returns an empty list (without calling the provider) when the thread has no
    completed assistant reply in its recent context. Propagates
    ``ThreadNotFoundError``; provider failures become
    ``SuggestionsUnavailableError``.
    """
    thread = threads_service.get_thread(conn, thread_id)
    rows = conn.execute(
        "SELECT role, content FROM messages"
        " WHERE thread_id = ? AND role IN ('user', 'assistant')"
        " AND status = 'complete'"
        " ORDER BY id DESC LIMIT ?",
        (thread_id, CONTEXT_MESSAGES),
    ).fetchall()
    recent = list(reversed(rows))
    if not recent or not any(row["role"] == "assistant" for row in recent):
        return []

    transcript = [
        {"role": row["role"], "content": row["content"][:1500]} for row in recent
    ]
    messages = [*transcript, {"role": "user", "content": SUGGESTION_PROMPT}]
    model = _model_for_thread(conn, thread)
    api_key = app_settings.get_openrouter_key(conn)
    if not api_key:
        raise SuggestionsUnavailableError(
            "OpenRouter API key is missing; set OPENROUTER_API_KEY"
        )
    try:
        reply = await openrouter.complete(messages, model, api_key=api_key)
    except openrouter.ProviderError as exc:
        raise SuggestionsUnavailableError(str(exc)) from exc
    return parse_suggestions(reply)
