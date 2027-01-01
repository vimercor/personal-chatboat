"""Tests for the app_settings-backed Enhance settings endpoints."""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, resolve_app_data_dir
from app.main import create_app
from app.providers.openrouter import ENHANCE_INSTRUCTION

ENV_MODEL = "test/env-model"


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    return tmp_path / "db.sqlite3"


@pytest.fixture
def client(db_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    import app.services.app_settings as app_settings_service

    monkeypatch.setattr(
        app_settings_service, "settings", Settings(enhance_model=ENV_MODEL)
    )
    app = create_app(Settings(database_path=db_path, enhance_model=ENV_MODEL))
    with TestClient(app) as test_client:
        yield test_client


def _rows(db_path: Path) -> list[tuple[str, str]]:
    conn = sqlite3.connect(db_path)
    try:
        return [
            (str(row[0]), str(row[1]))
            for row in conn.execute("SELECT key, value FROM app_settings ORDER BY key")
        ]
    finally:
        conn.close()


def test_get_enhance_returns_env_and_default_values(client: TestClient) -> None:
    response = client.get("/api/settings/enhance")

    assert response.status_code == 200, response.text
    assert response.json() == {"model": ENV_MODEL, "prompt": ENHANCE_INSTRUCTION}


def test_put_then_get_returns_saved_values(client: TestClient) -> None:
    saved = client.put(
        "/api/settings/enhance",
        json={"model": "test/override", "prompt": "Rewrite differently:"},
    )

    assert saved.status_code == 200, saved.text
    assert saved.json() == {"model": "test/override", "prompt": "Rewrite differently:"}
    assert client.get("/api/settings/enhance").json() == {
        "model": "test/override",
        "prompt": "Rewrite differently:",
    }


def test_put_invalid_model_returns_422_and_persists_nothing(
    client: TestClient, db_path: Path
) -> None:
    response = client.put(
        "/api/settings/enhance",
        json={"model": "no-slash", "prompt": "Rewrite differently:"},
    )

    assert response.status_code == 422, response.text
    assert _rows(db_path) == []


def test_put_empty_prompt_returns_400_and_persists_nothing(
    client: TestClient, db_path: Path
) -> None:
    response = client.put(
        "/api/settings/enhance",
        json={"model": "test/override", "prompt": "   "},
    )

    assert response.status_code == 400, response.text
    assert _rows(db_path) == []


def test_put_preserves_prompt_whitespace(client: TestClient) -> None:
    prompt = "Rewrite X:\n\nText:\n"
    response = client.put(
        "/api/settings/enhance", json={"model": "test/m", "prompt": prompt}
    )

    assert response.status_code == 200, response.text
    assert response.json()["prompt"] == prompt
    assert client.get("/api/settings/enhance").json()["prompt"] == prompt


def test_delete_clears_overrides(client: TestClient, db_path: Path) -> None:
    client.put("/api/settings/enhance", json={"model": "test/m", "prompt": "p:"})

    response = client.delete("/api/settings/enhance")

    assert response.status_code == 200, response.text
    body = client.get("/api/settings/enhance").json()
    assert body["model"] != "test/m"
    assert body["prompt"].endswith("Text:\n")
    assert _rows(db_path) == []
    assert client.app.state  # no-op guard; do not remove


def test_put_same_keys_twice_updates_in_place(client: TestClient, db_path: Path) -> None:
    first = client.put(
        "/api/settings/enhance",
        json={"model": "test/first", "prompt": "First prompt:"},
    )
    assert first.status_code == 200, first.text

    second = client.put(
        "/api/settings/enhance",
        json={"model": "test/second", "prompt": "Second prompt:"},
    )
    assert second.status_code == 200, second.text

    rows = _rows(db_path)
    assert len(rows) == 2
    assert dict(rows) == {
        "enhance_model": "test/second",
        "enhance_prompt": "Second prompt:",
    }


def test_theme_defaults_to_light(client: TestClient) -> None:
    assert client.get("/api/settings/theme").json() == {"theme": "light"}


def test_theme_round_trip(client: TestClient) -> None:
    saved = client.put("/api/settings/theme", json={"theme": "dark-warm"})
    assert saved.status_code == 200
    assert saved.json() == {"theme": "dark-warm"}
    assert client.get("/api/settings/theme").json() == {"theme": "dark-warm"}


def test_unknown_theme_rejected(client: TestClient) -> None:
    assert (
        client.put("/api/settings/theme", json={"theme": "sepia"}).status_code == 422
    )


def test_stored_unknown_theme_reads_as_light(
    client: TestClient, db_path: Path
) -> None:
    conn = sqlite3.connect(db_path)
    try:
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at)"
            " VALUES ('theme', 'sepia', 'now')"
        )
        conn.commit()
    finally:
        conn.close()
    assert client.get("/api/settings/theme").json() == {"theme": "light"}


# -- Compaction model routes --------------------------------------------------


def test_get_compaction_model_defaults_to_kimi(client: TestClient) -> None:
    """When nothing is persisted the default is moonshotai/kimi-k2.5."""
    response = client.get("/api/settings/compaction/model")
    assert response.status_code == 200, response.text
    assert response.json() == {"model": "moonshotai/kimi-k2.5"}


def test_put_then_get_compaction_model_round_trip(
    client: TestClient, db_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Saving a model persists locally and returns the saved value."""
    import app.providers.opencode as provider

    async def fake_write(model: str):
        pass

    monkeypatch.setattr(provider, "write_compaction_model", fake_write)

    saved = client.put(
        "/api/settings/compaction/model", json={"model": "openai/gpt-4"}
    )
    assert saved.status_code == 200, saved.text
    assert saved.json() == {"model": "openai/gpt-4"}

    # GET reads from local persistence without hitting the remote.
    result = client.get("/api/settings/compaction/model")
    assert result.status_code == 200, result.text
    assert result.json() == {"model": "openai/gpt-4"}

    assert _rows(db_path) == [("compaction_model", "openai/gpt-4")]


def test_put_empty_compaction_model_clears_remote_entry(
    client: TestClient, db_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Saving '' must call write_compaction_model('') to clear the agent entry."""
    import app.providers.opencode as provider

    captured: list = []

    async def fake_write(model: str):
        captured.append(model)

    monkeypatch.setattr(provider, "write_compaction_model", fake_write)

    saved = client.put("/api/settings/compaction/model", json={"model": ""})
    assert saved.status_code == 200, saved.text
    assert saved.json() == {"model": ""}
    assert captured == [""]
    assert _rows(db_path) == [("compaction_model", "")]


def test_put_no_slash_compaction_model_422_and_persists_nothing(
    client: TestClient, db_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A model without a slash must be rejected and nothing persisted."""
    import app.providers.opencode as provider

    async def fake_write(model: str):
        raise AssertionError("write_compaction_model must not be called")

    monkeypatch.setattr(provider, "write_compaction_model", fake_write)

    response = client.put(
        "/api/settings/compaction/model", json={"model": "no-slash"}
    )
    assert response.status_code == 422, response.text
    assert _rows(db_path) == []


def test_put_compaction_model_503_when_remote_fails(
    client: TestClient, db_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """If write_compaction_model raises OpenCodeError, return 503 and persist nothing."""
    import app.providers.opencode as provider

    async def fake_write(model: str):
        raise provider.OpenCodeError("server down", status_code=503)

    monkeypatch.setattr(provider, "write_compaction_model", fake_write)

    response = client.put(
        "/api/settings/compaction/model", json={"model": "openai/gpt-4"}
    )
    assert response.status_code == 503, response.text
    assert _rows(db_path) == []


# -- Suggestions model routes -----------------------------------------------


def test_get_suggestions_model_defaults_empty(client: TestClient) -> None:
    """When nothing is persisted, the suggestions model is empty (Auto)."""
    response = client.get("/api/settings/suggestions/model")
    assert response.status_code == 200, response.text
    assert response.json() == {"model": ""}


def test_put_then_get_suggestions_model_round_trip(
    client: TestClient, db_path: Path
) -> None:
    saved = client.put(
        "/api/settings/suggestions/model", json={"model": "openai/gpt-4o-mini"}
    )
    assert saved.status_code == 200, saved.text
    assert saved.json() == {"model": "openai/gpt-4o-mini"}

    result = client.get("/api/settings/suggestions/model")
    assert result.status_code == 200, result.text
    assert result.json() == {"model": "openai/gpt-4o-mini"}

    assert _rows(db_path) == [("suggestions_model", "openai/gpt-4o-mini")]


def test_put_empty_suggestions_model_means_auto(
    client: TestClient, db_path: Path
) -> None:
    saved = client.put("/api/settings/suggestions/model", json={"model": ""})
    assert saved.status_code == 200, saved.text
    assert saved.json() == {"model": ""}
    assert client.get("/api/settings/suggestions/model").json() == {"model": ""}
    assert _rows(db_path) == [("suggestions_model", "")]


def test_put_invalid_suggestions_model_422_persists_nothing(
    client: TestClient, db_path: Path
) -> None:
    response = client.put(
        "/api/settings/suggestions/model", json={"model": "no-slash"}
    )
    assert response.status_code == 422, response.text
    assert _rows(db_path) == []


@pytest.mark.parametrize(
    "model", ["opencode/agent", "opencode/deepseek-v4.1-flash-free"]
)
def test_put_opencode_suggestions_model_422_persists_nothing(
    client: TestClient, db_path: Path, model: str
) -> None:
    response = client.put("/api/settings/suggestions/model", json={"model": model})
    assert response.status_code == 422, response.text
    assert "openrouter" in response.json()["detail"].lower()
    assert _rows(db_path) == []


# -- Data directory resolution ------------------------------------------------


def test_explicit_app_data_dir_wins() -> None:
    assert resolve_app_data_dir("/srv/state", Path("/x/data/app.sqlite3")) == Path(
        "/srv/state"
    )


def test_data_dir_defaults_beside_explicit_database_path() -> None:
    # prod sets only DATABASE_PATH
    assert resolve_app_data_dir(None, Path("/x/prod/data/app.sqlite3")) == Path(
        "/x/prod/data"
    )


def test_data_dir_defaults_to_dot_data_for_the_default_database() -> None:
    assert resolve_app_data_dir(None, Path("./app.sqlite3")) == Path("./data")


def test_disagreement_is_logged(caplog: pytest.LogCaptureFixture) -> None:
    resolve_app_data_dir("/srv/state", Path("/x/prod/data/app.sqlite3"))
    assert "APP_DATA_DIR" in caplog.text


def test_database_path_defaults_into_data_dir(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("DATABASE_PATH", raising=False)
    monkeypatch.delenv("APP_DATA_DIR", raising=False)
    assert Settings.from_env(env_file=None).database_path == Path("./data/app.sqlite3")

    monkeypatch.setenv("APP_DATA_DIR", "/srv/state")
    assert Settings.from_env(env_file=None).database_path == Path(
        "/srv/state/app.sqlite3"
    )


def test_app_data_dir_derives_from_database_path() -> None:
    assert Settings(database_path=Path("/tmp/x/db.sqlite3")).app_data_dir == Path(
        "/tmp/x"
    )
