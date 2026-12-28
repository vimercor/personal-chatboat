"""Keyword and date recall over stored messages.

Two FTS5 indexes back keyword search: ``messages_fts`` for whole words and
``messages_fts_trigram`` for substrings of a single token. User text never
reaches ``MATCH`` raw: every token is wrapped in an FTS5 string literal (with
quotes doubled) and the tokens are combined with ``AND``.
"""

import re
import sqlite3
from dataclasses import dataclass
from datetime import datetime

SOURCES = frozenset({"chat", "scheduled", "imported"})
_WORD_INDEX = "messages_fts"
_TRIGRAM_INDEX = "messages_fts_trigram"
_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
_DATE_ONLY_SNIPPET_CHARS = 160
_MIN_TRIGRAM_LENGTH = 3
_DEFAULT_LIMIT = 20
_MAX_LIMIT = 100


@dataclass(frozen=True)
class SearchHit:
    """One matching message, with the thread title joined in."""

    thread_id: int
    thread_title: str
    message_id: int
    role: str
    snippet: str
    created_at: str


class RecallValidationError(ValueError):
    """The recall request is malformed and maps to HTTP 400."""


def _validate_date(value: str | None, field: str) -> str | None:
    """Return *value* when it is a strict ``YYYY-MM-DD`` date, else raise."""
    if value is None:
        return None
    text = value.strip()
    if not _DATE_RE.fullmatch(text):
        raise RecallValidationError(f"{field} must be YYYY-MM-DD, got {value!r}")
    try:
        datetime.strptime(text, "%Y-%m-%d")
    except ValueError as exc:
        raise RecallValidationError(f"{field} must be a real date, got {value!r}") from exc
    return text


def _quote(token: str) -> str:
    """Wrap *token* in an FTS5 string literal, doubling embedded quotes."""
    return '"' + token.replace('"', '""') + '"'


def _match_expression(tokens: list[str]) -> tuple[str, str]:
    """Choose the index and build a MATCH expression that is always literal.

    A single token of at least three characters uses the trigram index for
    substring matching; everything else uses the word index with ``AND``.
    The last token gets a ``*`` so a prefix still matches.
    """
    if len(tokens) == 1 and len(tokens[0]) >= _MIN_TRIGRAM_LENGTH:
        return _TRIGRAM_INDEX, _quote(tokens[0]) + "*"
    quoted = [_quote(token) for token in tokens]
    quoted[-1] += "*"
    return _WORD_INDEX, " AND ".join(quoted)


def _filters(
    start: str | None,
    end: str | None,
    thread_id: int | None,
    source: str | None,
) -> tuple[list[str], list[object]]:
    """Clauses shared by the keyword and date-only paths.

    Context briefings and in-flight messages are never recall results.
    """
    clauses = ["m.role != 'context'", "m.status != 'streaming'"]
    params: list[object] = []
    if start is not None and end is not None:
        clauses.append("date(m.created_at) BETWEEN date(?) AND date(?)")
        params.extend([start, end])
    elif start is not None:
        clauses.append("date(m.created_at) >= date(?)")
        params.append(start)
    elif end is not None:
        clauses.append("date(m.created_at) <= date(?)")
        params.append(end)
    if thread_id is not None:
        clauses.append("m.thread_id = ?")
        params.append(thread_id)
    if source is not None:
        clauses.append("t.source = ?")
        params.append(source)
    return clauses, params


def _to_hit(row: sqlite3.Row) -> SearchHit:
    return SearchHit(**dict(row))


def _match_search(
    conn: sqlite3.Connection,
    tokens: list[str],
    *,
    start: str | None,
    end: str | None,
    thread_id: int | None,
    source: str | None,
    limit: int,
) -> list[SearchHit]:
    index, match = _match_expression(tokens)
    clauses, params = _filters(start, end, thread_id, source)
    sql = (
        "SELECT m.thread_id, t.title AS thread_title, m.id AS message_id, m.role,"
        f" snippet({index}, 0, '<b>', '</b>', '…', 40) AS snippet, m.created_at"
        f" FROM {index}"
        f" JOIN messages m ON m.id = {index}.rowid"
        " JOIN threads t ON t.id = m.thread_id"
        f" WHERE {index} MATCH ? AND " + " AND ".join(clauses) +
        f" ORDER BY bm25({index}) ASC, m.id ASC LIMIT ?"
    )
    rows = conn.execute(sql, [match, *params, limit]).fetchall()
    return [_to_hit(row) for row in rows]


def _date_search(
    conn: sqlite3.Connection,
    *,
    start: str | None,
    end: str | None,
    thread_id: int | None,
    source: str | None,
    limit: int,
) -> list[SearchHit]:
    clauses, params = _filters(start, end, thread_id, source)
    sql = (
        "SELECT m.thread_id, t.title AS thread_title, m.id AS message_id, m.role,"
        f" substr(m.content, 1, {_DATE_ONLY_SNIPPET_CHARS}) AS snippet, m.created_at"
        " FROM messages m JOIN threads t ON t.id = m.thread_id"
        " WHERE " + " AND ".join(clauses) +
        " ORDER BY m.created_at DESC, m.id DESC LIMIT ?"
    )
    rows = conn.execute(sql, [*params, limit]).fetchall()
    return [_to_hit(row) for row in rows]


def search_messages(
    conn: sqlite3.Connection,
    *,
    q: str | None = None,
    from_: str | None = None,
    to: str | None = None,
    thread_id: int | None = None,
    source: str | None = None,
    limit: int = _DEFAULT_LIMIT,
) -> list[SearchHit]:
    """Search messages by keyword, date range, thread, and thread source.

    ``q=None`` (or blank) filters by date/thread/source only; without a date
    bound that request is rejected. ``limit`` is clamped, never rejected.
    """
    if source is not None and source not in SOURCES:
        raise RecallValidationError(f"unknown source: {source!r}")
    start = _validate_date(from_, "from")
    end = _validate_date(to, "to")
    limit = max(1, min(_MAX_LIMIT, limit))

    tokens = (q or "").split()
    if not tokens:
        if start is None and end is None:
            raise RecallValidationError("q or a date range is required")
        return _date_search(
            conn,
            start=start,
            end=end,
            thread_id=thread_id,
            source=source,
            limit=limit,
        )
    return _match_search(
        conn,
        tokens,
        start=start,
        end=end,
        thread_id=thread_id,
        source=source,
        limit=limit,
    )
