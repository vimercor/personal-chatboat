"""Tests for agent CRUD, model validation, and the in-use delete guard."""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.config import Settings
from app.db import get_db, init_db
from app.main import create_app
from app.models import AgentCreate, AgentUpdate
from app.services.agents import (
    AgentInUseError,
    create_agent,
    delete_agent,
    list_agents,
    update_agent,
)


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "chat.sqlite3"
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


def test_create_and_list_agent(client: TestClient, conn: sqlite3.Connection) -> None:
    payload = {
        "name": "Researcher",
        "system_prompt": "You research things carefully.",
        "model": "anthropic/claude-3.5-sonnet",
        "temperature": 0.4,
    }

    response = client.post("/api/agents", json=payload)
    assert response.status_code == 201, response.text
    created = response.json()
    assert created["id"] > 0
    assert created["name"] == "Researcher"
    assert created["system_prompt"] == "You research things carefully."
    assert created["model"] == "anthropic/claude-3.5-sonnet"
    assert created["temperature"] == 0.4
    assert created["created_at"] and created["updated_at"]

    listing = client.get("/api/agents")
    assert listing.status_code == 200, listing.text
    names = {agent["name"] for agent in listing.json()}
    assert {"Assistant", "Researcher"} <= names
    assert created["id"] in {agent.id for agent in list_agents(conn)}


def test_agent_created_while_running_gets_a_memory_key(
    conn: sqlite3.Connection,
) -> None:
    # Startup backfill never sees this row: the server is already running.
    agent = create_agent(
        conn,
        AgentCreate(
            name="42 peer",
            system_prompt="",
            model="openai/gpt-4o",
            temperature=0.7,
        ),
    )
    assert agent.memory_key == "42-peer"


def test_agents_created_with_the_same_name_get_distinct_memory_keys(
    conn: sqlite3.Connection,
) -> None:
    first = create_agent(
        conn,
        AgentCreate(name="Sales Team", system_prompt="", model="openai/gpt-4o", temperature=0.7),
    )
    second = create_agent(
        conn,
        AgentCreate(name="sales-team", system_prompt="", model="openai/gpt-4o", temperature=0.7),
    )
    assert first.memory_key == "sales-team"
    assert second.memory_key == "sales-team-2"


def test_update_system_prompt(client: TestClient, conn: sqlite3.Connection) -> None:
    agent = create_agent(
        conn,
        AgentCreate(
            name="Writer",
            system_prompt="Original prompt.",
            model="openai/gpt-4o",
            temperature=0.7,
        ),
    )

    response = client.put(
        f"/api/agents/{agent.id}", json={"system_prompt": "Updated prompt."}
    )
    assert response.status_code == 200, response.text
    assert response.json()["system_prompt"] == "Updated prompt."

    # Partial service update leaves other fields untouched.
    updated = update_agent(conn, agent.id, AgentUpdate(temperature=0.9))
    assert updated.temperature == 0.9
    assert updated.system_prompt == "Updated prompt."
    assert updated.name == "Writer"

    # Explicit nulls are treated as "no change" rather than writing NULL.
    nulls = client.put(f"/api/agents/{agent.id}", json={"model": None, "temperature": None})
    assert nulls.status_code == 200, nulls.text
    assert nulls.json()["model"] == "openai/gpt-4o"
    assert nulls.json()["temperature"] == 0.9


def test_delete_agent_in_use_returns_error(
    client: TestClient, conn: sqlite3.Connection
) -> None:
    agent = create_agent(
        conn,
        AgentCreate(
            name="Attached",
            system_prompt="Prompt.",
            model="openai/gpt-4o",
            temperature=0.7,
        ),
    )
    conn.execute(
        "INSERT INTO threads (agent_id, title, created_at) VALUES (?, ?, ?)",
        (agent.id, "A chat", "2026-01-01T00:00:00+00:00"),
    )
    conn.commit()

    with pytest.raises(AgentInUseError):
        delete_agent(conn, agent.id)

    response = client.delete(f"/api/agents/{agent.id}")
    assert response.status_code == 409, response.text
    assert "thread" in response.json()["detail"].lower()

    assert agent.id in {remaining.id for remaining in list_agents(conn)}

    # Once the thread is gone, deletion succeeds.
    conn.execute("DELETE FROM threads WHERE agent_id = ?", (agent.id,))
    conn.commit()
    ok = client.delete(f"/api/agents/{agent.id}")
    assert ok.status_code == 204, ok.text
    assert agent.id not in {remaining.id for remaining in list_agents(conn)}


def test_invalid_model_id_rejected(client: TestClient, conn: sqlite3.Connection) -> None:
    with pytest.raises(ValidationError):
        AgentCreate(
            name="Bad",
            system_prompt="Prompt.",
            model="model-without-provider",
            temperature=0.7,
        )

    response = client.post(
        "/api/agents",
        json={
            "name": "Bad",
            "system_prompt": "Prompt.",
            "model": "model-without-provider",
            "temperature": 0.7,
        },
    )
    assert response.status_code == 422, response.text

    # No agent was created; only the seeded default remains.
    assert len(list_agents(conn)) == 1
