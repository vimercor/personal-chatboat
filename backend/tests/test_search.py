"""Tests for the keyword and date recall endpoint and service."""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import get_db, init_db
from app.main import create_app
from app.services.recall import SearchHit, search_messages

_DAY1 = "2026-01-01T09:00:00+00:00"
_DAY2 = "2026-01-02T09:00:00+00:00"
_DAY3 = "2026-01-03T09:00:00+00:00"


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "recall.sqlite3"
    init_db(path)
    return path


@pytest.fixture
def conn(db_path: Path):
    connection = sqlite3.connect(db_path, check_same_thread=False)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys=ON")
    try:
        yield connection
    finally:
        connection.close()


@pytest.fixture
def client(db_path: Path, conn: sqlite3.Connection) -> TestClient:
    app = create_app(Settings(database_path=db_path))
    app.dependency_overrides[get_db] = lambda: conn
    return TestClient(app)


def _thread(conn: sqlite3.Connection, title: str, source: str = "chat") -> int:
    cursor = conn.execute(
        "INSERT INTO threads (agent_id, title, source, created_at) VALUES (1, ?, ?, ?)",
        (title, source, _DAY1),
    )
    return int(cursor.lastrowid)


def _message(
    conn: sqlite3.Connection,
    thread_id: int,
    role: str,
    content: str,
    created_at: str,
    status: str = "complete",
) -> int:
    cursor = conn.execute(
        "INSERT INTO messages (thread_id, role, content, status, created_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (thread_id, role, content, status, created_at),
    )
    return int(cursor.lastrowid)


@pytest.fixture
def seeded(conn: sqlite3.Connection) -> dict[str, int]:
    """One chat thread with messages a day apart, plus imported and ranking threads.

    ``role='context'`` and ``status='streaming'`` rows both contain "needle" and
    must never surface. The imported thread only holds "report imported".
    """
    chat = _thread(conn, "Chat thread")
    day1 = _message(conn, chat, "user", "report alpha bravo", _DAY1)
    context = _message(conn, chat, "context", "report secret needle briefing", _DAY1)
    streaming = _message(
        conn, chat, "assistant", "report partial needle draft", _DAY2, status="streaming"
    )
    day2 = _message(conn, chat, "assistant", "report charlie delta", _DAY2)
    day3 = _message(conn, chat, "user", "report personal-chatbot", _DAY3)

    imported = _thread(conn, "Imported thread", source="imported")
    imported_message = _message(
        conn, imported, "user", "report imported session", "2026-01-05T09:00:00+00:00"
    )

    ranking = _thread(conn, "Ranking thread")
    best = _message(
        conn, ranking, "user", "ranking ranking ranking ranking", "2026-02-01T09:00:00+00:00"
    )
    worse = _message(
        conn,
        ranking,
        "assistant",
        "ranking padding padding padding padding",
        "2026-02-02T09:00:00+00:00",
    )

    conn.commit()
    return {
        "chat": chat,
        "day1": day1,
        "context": context,
        "streaming": streaming,
        "day2": day2,
        "day3": day3,
        "imported": imported,
        "imported_message": imported_message,
        "best": best,
        "worse": worse,
    }


def _ids(response) -> list[int]:
    return [hit["message_id"] for hit in response.json()]


def test_date_only_query_returns_rows(
    client: TestClient, seeded: dict[str, int]
) -> None:
    response = client.get(
        "/api/search", params={"from": "2026-01-02", "to": "2026-01-02"}
    )
    assert response.status_code == 200
    hits = response.json()
    assert [hit["message_id"] for hit in hits] == [seeded["day2"]]
    assert hits[0]["thread_id"] == seeded["chat"]
    assert hits[0]["thread_title"] == "Chat thread"
    assert hits[0]["role"] == "assistant"
    assert hits[0]["snippet"] == "report charlie delta"
    assert hits[0]["created_at"] == _DAY2
    assert set(hits[0]) == {
        "thread_id",
        "thread_title",
        "message_id",
        "role",
        "snippet",
        "created_at",
    }


def test_word_query_ranks_and_snippets(client: TestClient, seeded: dict[str, int]) -> None:
    response = client.get("/api/search", params={"q": "report"})
    assert response.status_code == 200
    hits = response.json()
    ids = {hit["message_id"] for hit in hits}
    assert ids == {
        seeded["day1"],
        seeded["day2"],
        seeded["day3"],
        seeded["imported_message"],
    }
    for hit in hits:
        assert "<b>report</b>" in hit["snippet"]
    # Nothing with role='context' or status='streaming' can appear.
    assert seeded["context"] not in ids
    assert seeded["streaming"] not in ids
    assert all(hit["role"] != "context" for hit in hits)

    ranked = client.get("/api/search", params={"q": "ranking"}).json()
    assert [hit["message_id"] for hit in ranked] == [seeded["best"], seeded["worse"]]


def test_substring_query_uses_trigram(client: TestClient, seeded: dict[str, int]) -> None:
    # "sonal" only occurs mid-word, so only the trigram index can find it.
    response = client.get("/api/search", params={"q": "sonal"})
    assert response.status_code == 200
    assert _ids(response) == [seeded["day3"]]
    assert "<b>sonal</b>-chatbot" in response.json()[0]["snippet"]

    # A query shorter than three characters cannot use the trigram index but
    # must still return cleanly.
    short = client.get("/api/search", params={"q": "ab"})
    assert short.status_code == 200
    assert isinstance(short.json(), list)


def test_source_filter_excludes_imported_threads(
    client: TestClient, seeded: dict[str, int]
) -> None:
    chat_only = client.get("/api/search", params={"q": "report", "source": "chat"})
    assert chat_only.status_code == 200
    assert {hit["message_id"] for hit in chat_only.json()} == {
        seeded["day1"],
        seeded["day2"],
        seeded["day3"],
    }

    imported_only = client.get(
        "/api/search", params={"q": "report", "source": "imported"}
    )
    assert imported_only.status_code == 200
    assert _ids(imported_only) == [seeded["imported_message"]]


def test_empty_query_and_empty_range_is_400(
    client: TestClient, seeded: dict[str, int]
) -> None:
    assert client.get("/api/search").status_code == 400
    assert client.get("/api/search", params={"q": ""}).status_code == 400
    assert client.get("/api/search", params={"q": "   "}).status_code == 400
    # A thread or source filter alone is not a query.
    assert client.get("/api/search", params={"thread_id": seeded["chat"]}).status_code == 400
    assert client.get("/api/search", params={"source": "chat"}).status_code == 400


@pytest.mark.parametrize(
    "q",
    [
        'he said "hi"',
        "-foo",
        "NEAR(a b)",
        "a OR b",
        '"',
        "((",
        "*",
        "title:secret",
    ],
)
def test_match_sanitization_never_errors(client: TestClient, q: str) -> None:
    response = client.get("/api/search", params={"q": q})
    assert response.status_code == 200
    assert isinstance(response.json(), list)


def test_context_and_streaming_never_appear(
    client: TestClient, seeded: dict[str, int]
) -> None:
    word = client.get("/api/search", params={"q": "needle"})
    assert word.status_code == 200
    assert word.json() == []

    ranged = client.get(
        "/api/search", params={"from": "2026-01-01", "to": "2026-01-03"}
    )
    assert ranged.status_code == 200
    ids = _ids(ranged)
    assert set(ids) == {seeded["day1"], seeded["day2"], seeded["day3"]}
    assert seeded["context"] not in ids
    assert seeded["streaming"] not in ids


def test_limit_is_clamped_not_rejected(client: TestClient, seeded: dict[str, int]) -> None:
    params = {"from": "2026-01-01", "to": "2026-01-03"}
    low = client.get("/api/search", params={**params, "limit": 0})
    assert low.status_code == 200
    assert len(low.json()) == 1

    high = client.get("/api/search", params={**params, "limit": 9999})
    assert high.status_code == 200
    assert len(high.json()) == 3


def test_date_range_is_inclusive_at_both_ends(
    client: TestClient, seeded: dict[str, int]
) -> None:
    response = client.get(
        "/api/search", params={"from": "2026-01-03", "to": "2026-01-03"}
    )
    assert response.status_code == 200
    assert _ids(response) == [seeded["day3"]]


def test_thread_id_filter(client: TestClient, seeded: dict[str, int]) -> None:
    response = client.get(
        "/api/search", params={"q": "report", "thread_id": seeded["imported"]}
    )
    assert response.status_code == 200
    assert _ids(response) == [seeded["imported_message"]]


@pytest.mark.parametrize(
    "params",
    [
        {"from": "2026-02-30"},
        {"to": "yesterday"},
        {"from": "20260101"},
        {"from": "", "to": "2026-01-01"},
    ],
)
def test_malformed_dates_are_400(client: TestClient, params: dict[str, str]) -> None:
    assert client.get("/api/search", params=params).status_code == 400


def test_unknown_source_is_400(client: TestClient) -> None:
    response = client.get("/api/search", params={"q": "report", "source": "web"})
    assert response.status_code == 400


def test_service_returns_search_hits(
    conn: sqlite3.Connection, seeded: dict[str, int]
) -> None:
    hits = search_messages(conn, q="report")
    assert hits
    assert all(isinstance(hit, SearchHit) for hit in hits)
    hit = next(hit for hit in hits if hit.message_id == seeded["day2"])
    assert hit.thread_id == seeded["chat"]
    assert hit.thread_title == "Chat thread"
    assert hit.role == "assistant"
