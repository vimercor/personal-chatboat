"""Keyword and date recall over stored messages.

Two FTS5 indexes back keyword search: ``messages_fts`` for whole words and
``messages_fts_trigram`` for substrings of a single token. User text never
reaches ``MATCH`` raw: every token is wrapped in an FTS5 string literal (with
quotes doubled). :func:`search_messages` combines the tokens with ``AND``, since
an explicit query means every term; :func:`build_briefing` uses ``OR`` through
:func:`_search_any`, because a first message is prose and requiring every word
in one past message finds nothing. The briefing filters function words first
(:func:`_briefing_tokens`): an ``OR`` over "the" and "we" matches the corpus.
"""

import json
import re
import sqlite3
import unicodedata
from dataclasses import dataclass
from datetime import datetime

SOURCES = frozenset({"chat", "scheduled", "imported"})
_BRIEFING_NOTES = 3
_BRIEFING_HITS = 5
_BRIEFING_QUERY_TOKENS = 12
_BRIEFING_LIMIT = 2048
# A note's narrative is cut this short so its facts survive the budget; the
# facts are the durable lines, the summary is context for them.
_NOTE_SUMMARY_CHARS = 160
# How many notes to score when choosing the three that get shown.
_NOTE_CANDIDATES = 20
# Below this many bytes a cut line says nothing worth reading, so it is dropped
# instead of being emitted as a fragment such as a bare "-".
_MIN_PARTIAL_LINE = 24
_MARK_RE = re.compile(r"</?b>")
_WORD_INDEX = "messages_fts"
_TRIGRAM_INDEX = "messages_fts_trigram"
_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
_DATE_ONLY_SNIPPET_CHARS = 160
_MIN_TRIGRAM_LENGTH = 3
_DEFAULT_LIMIT = 20
_MAX_LIMIT = 100
_MIN_CONTENT_LENGTH = 3
# Two-character tokens that still carry meaning as search terms. "ok" answers
# a question; "id" and "db" are the common local shorthands for identifiers and
# databases. Technical three-letter terms (ssl, dns, api, …) already clear the
# length floor and need no entry here.
_SHORT_CONTENT_WORDS = frozenset({"ok", "id", "db", "os", "ai", "ui"})
# Punctuation trimmed from a token's edges before the stopword comparison, so
# "the," and "¿que?" are caught without discarding the content after a dash.
_TOKEN_EDGES = ".,;:!?¿¡\"'()[]{}«»…—–"
def _fold(text: str) -> str:
    """Lower-case *text* and strip its accents, so ``qué`` and ``que`` match.

    The FTS index normalises diacritics itself, so a stopword written with an
    accent would otherwise slip through the filter and then match as its
    unaccented form — which is precisely the stopword noise this filter exists
    to remove.
    """
    decomposed = unicodedata.normalize("NFKD", text.lower())
    return "".join(char for char in decomposed if not unicodedata.combining(char))


# English and Spanish function words. The user writes both, sometimes in one
# sentence, so a briefing query is filtered against the union. Folded, so the
# accented spellings (qué, cómo, dónde, está) are covered without listing each
# one. This is not a stemming list: content words such as get, make, need, want
# and know stay.
_STOPWORDS = frozenset(
    _fold(word)
    for word in """
    a an the and or but if of in on at to for from by with about into is are was
    were be been being do does did have has had will would can could should may
    might must i me my we us our you your he him his she her it its they them
    their this that these those there here what which who whom whose when where
    why how not no so than then too very just only also some any all each other
    such own as up out off again more most s t don
    el la los las un una unos unas de del al en con por para sin sobre entre
    hasta desde que y o pero si se su sus tu tus mi mis es son era fue ser estar
    esta este esto ese esa esos esas lo le les me te nos os muy más menos también
    como cuando donde porque ya hay ha han he has hemos tiene tengo
    """.split()
)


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


def _any_expression(tokens: list[str]) -> tuple[str, str]:
    """Build an ``OR`` MATCH expression for the briefing's hit search.

    :func:`search_messages` narrows with ``AND``, which suits an explicit query
    but makes the briefing find almost nothing: a first message of ordinary
    words would need a past message to contain every one of them. Here any
    token may match and bm25 ranks the best. Only the first
    ``_BRIEFING_QUERY_TOKENS`` non-empty tokens are used, so a pasted paragraph
    cannot build an unbounded expression; the last token still gets a ``*``.
    """
    bounded = [token for token in tokens if token][:_BRIEFING_QUERY_TOKENS]
    if not bounded:
        raise ValueError("at least one token is required")
    quoted = [_quote(token) for token in bounded]
    quoted[-1] += "*"
    return _WORD_INDEX, " OR ".join(quoted)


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


def _match_rows(
    conn: sqlite3.Connection,
    index: str,
    match: str,
    clauses: list[str],
    params: list[object],
    limit: int,
) -> list[SearchHit]:
    """Run one keyword MATCH: same JOIN, snippet, and bm25 ordering throughout."""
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
    return _match_rows(conn, index, match, clauses, params, limit)


def _search_any(
    conn: sqlite3.Connection, tokens: list[str], limit: int
) -> list[SearchHit]:
    """Up to *limit* messages matching any of *tokens*, best bm25 hit first.

    The briefing's private variant of :func:`search_messages`: the same
    whitelist filters and ordering, but ``OR`` between tokens (see
    :func:`_any_expression`) and no date, thread, or source scope.
    """
    index, match = _any_expression(tokens)
    clauses, params = _filters(None, None, None, None)
    return _match_rows(conn, index, match, clauses, params, limit)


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


def _cap_utf8(text: str, limit_bytes: int) -> str:
    """Cut *text* to at most *limit_bytes*, never splitting a character."""
    data = text.encode("utf-8")
    if len(data) <= limit_bytes:
        return text
    cut = max(int(limit_bytes), 0)
    while 0 < cut < len(data) and (data[cut] & 0xC0) == 0x80:
        cut -= 1
    return data[:cut].decode("utf-8", errors="replace").rstrip()


def _cap_lines(lines: list[str], limit_bytes: int) -> str:
    """Join whole lines while they fit; shorten the first one that does not.

    Cutting the joined text at a byte offset lands mid-word and once left a
    briefing whose last line was a bare "-", the remnant of a hit line. Keeping
    line boundaries and marking a shortened line keeps every line readable.
    """
    kept: list[str] = []
    used = 0
    for line in lines:
        separator = 1 if kept else 0
        cost = len(line.encode("utf-8")) + separator
        if used + cost <= limit_bytes:
            kept.append(line)
            used += cost
            continue
        partial = _truncate_line(line, limit_bytes - used - separator)
        if partial:
            kept.append(partial)
        break
    return "\n".join(kept)


def _truncate_line(line: str, room: int) -> str:
    """Cut *line* to *room* bytes, ending in an ellipsis, or ``""``.

    A fragment too short to carry meaning — or one with no word in it — is
    worse than a clean stop, so it is dropped.
    """
    ellipsis = "…"
    budget = room - len(ellipsis.encode("utf-8"))
    if budget < _MIN_PARTIAL_LINE:
        return ""
    head = _cap_utf8(line, budget)
    if not any(char.isalnum() for char in head):
        return ""
    last_space = head.rstrip().rfind(" ")
    # Only break on a word when the break still leaves most of the room used.
    if last_space >= len(head) * 0.6:
        head = head[:last_space]
    head = head.rstrip()
    if not any(char.isalnum() for char in head):
        return ""
    return f"{head}{ellipsis}"


def _note_date(created_at: str) -> str:
    """The note's calendar date, so same-titled notes can be told apart."""
    return created_at[:10]


def _note_facts(raw: str) -> list[str]:
    """Decode a note's JSON facts, ignoring anything malformed."""
    try:
        facts = json.loads(raw)
    except (TypeError, ValueError):
        return []
    if not isinstance(facts, list):
        return []
    return [fact.strip() for fact in facts if isinstance(fact, str) and fact.strip()]


def _briefing_tokens(text: str) -> list[str]:
    """Return the content words of *text*, in order, for the briefing search.

    A first message is prose, so function words are dropped before the ``OR``
    expression is built: an any-word search over "can", "we" and "the" matches
    almost every stored message, and bm25 then ranks noise. Tokens shorter than
    three characters and pure punctuation go too, except the short content
    words in :data:`_SHORT_CONTENT_WORDS`; stopwords are matched
    case-insensitively against the English/Spanish union.
    """
    tokens: list[str] = []
    for raw in text.split():
        token = raw.strip(_TOKEN_EDGES)
        if not token or not any(char.isalnum() for char in token):
            continue
        folded = _fold(token)
        if folded in _STOPWORDS:
            continue
        if len(folded) < _MIN_CONTENT_LENGTH and folded not in _SHORT_CONTENT_WORDS:
            continue
        tokens.append(token)
    return tokens


def _note_score(row: sqlite3.Row, tokens: set[str]) -> int:
    """How many of *tokens* the note mentions, folded so accents do not hide a match."""
    haystack = _fold(
        " ".join(str(row[key]) for key in ("thread_title", "summary", "facts"))
    )
    return sum(1 for token in tokens if token in haystack)


def _related_notes(
    conn: sqlite3.Connection,
    thread_id: int,
    agent_id: int,
    project_id: int | None,
    first_message: str,
) -> list[sqlite3.Row]:
    """The notes worth showing for this thread: matching ones first, then the newest.

    One query over the union means the limit is three notes overall, not three
    per scope. The current thread is always excluded. Ranking by the session's
    first message is what lets an older note answer a question that the three
    newest notes have since pushed aside; when nothing matches, recency is the
    whole order, which is the continuity case.
    """
    sql = (
        "SELECT t.title AS thread_title, sn.summary, sn.facts, sn.created_at, sn.id"
        " FROM session_notes sn JOIN threads t ON t.id = sn.thread_id"
        " WHERE sn.thread_id != ? AND (t.agent_id = ?"
    )
    params: list[object] = [thread_id, agent_id]
    if project_id is not None:
        sql += " OR t.project_id = ?"
        params.append(project_id)
    sql += ") ORDER BY sn.created_at DESC, sn.id DESC LIMIT ?"
    params.append(_NOTE_CANDIDATES)
    rows = conn.execute(sql, params).fetchall()

    tokens = {_fold(token) for token in _briefing_tokens(first_message)}
    if not tokens:
        return rows[:_BRIEFING_NOTES]

    ranked = sorted(
        rows,
        key=lambda row: (_note_score(row, tokens), row["created_at"], row["id"]),
        reverse=True,
    )[:_BRIEFING_NOTES]
    # Chosen by relevance, then shown newest first: the briefing reads as time.
    return sorted(ranked, key=lambda row: (row["created_at"], row["id"]), reverse=True)


def _cap_summary(text: str) -> str:
    """Shorten a note's narrative, keeping its facts inside the budget."""
    if len(text) <= _NOTE_SUMMARY_CHARS:
        return text
    head = text[:_NOTE_SUMMARY_CHARS]
    cut = head.rfind(" ")
    if cut >= len(head) * 0.6:
        head = head[:cut]
    return f"{head.rstrip()}…"


def build_briefing(
    conn: sqlite3.Connection,
    thread_id: int,
    first_message: str,
    limit_bytes: int = _BRIEFING_LIMIT,
) -> str | None:
    """Compose the session-start briefing, or ``None`` when nothing is known.

    Notes come from threads sharing this thread's agent or project; hits come
    from an any-term keyword search of *first_message* (see
    :func:`_search_any`). The result is capped at *limit_bytes* of UTF-8, so a
    huge note can never flood the prompt.
    """
    if not first_message.strip():
        return None
    thread = conn.execute(
        "SELECT agent_id, project_id FROM threads WHERE id = ?", (thread_id,)
    ).fetchone()
    if thread is None:
        return None

    lines: list[str] = []
    notes = _related_notes(
        conn, thread_id, int(thread["agent_id"]), thread["project_id"], first_message
    )
    if notes:
        lines.append("Recent session notes:")
        for note in notes:
            # The date tells apart two notes that share a title — the same
            # question asked twice reads very differently a day apart.
            head = f"- {_note_date(str(note['created_at']))} {note['thread_title']}"
            summary = _cap_summary(note["summary"].strip())
            facts = _note_facts(note["facts"])
            if facts:
                # Facts first: they are the durable lines, and a long summary
                # above them is exactly what pushed an age off the budget.
                lines.append(f"{head}:")
                lines.extend(f"  - {fact}" for fact in facts)
                if summary:
                    lines.append(f"  - Summary: {summary}")
            else:
                lines.append(f"{head}: {summary}" if summary else head)

    hit_lines = []
    tokens = _briefing_tokens(first_message)
    # No content words means no honest search: never fall back to stopwords.
    if tokens:
        hits = [
            hit
            for hit in _search_any(conn, tokens, _BRIEFING_HITS)
            if hit.thread_id != thread_id
        ]
        for hit in hits:
            snippet = " ".join(_MARK_RE.sub("", hit.snippet).split())
            if snippet:
                hit_lines.append(f"- {hit.thread_title} ({hit.role}): {snippet}")
    if hit_lines:
        lines.append("Related messages:")
        lines.extend(hit_lines)

    text = _cap_lines(lines, limit_bytes).strip()
    return text or None
