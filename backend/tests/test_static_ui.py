"""Tests for the served UI and the first-run setup page."""

from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def _dist(tmp_path: Path) -> Path:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html><body>SPA</body></html>")
    (dist / "assets" / "app.js").write_text("console.log('ui')")
    return dist


def _settings(tmp_path: Path, dist: Path, **overrides) -> Settings:
    return Settings(
        database_path=tmp_path / "db.sqlite3",
        frontend_dist=dist,
        **overrides,
    )


def test_root_serves_setup_page_without_key(tmp_path: Path) -> None:
    dist = _dist(tmp_path)
    app = create_app(_settings(tmp_path, dist))
    with TestClient(app) as client:
        response = client.get("/")
    assert response.status_code == 200
    assert "Connect OpenRouter" in response.text


def test_root_serves_built_index_with_key(tmp_path: Path) -> None:
    dist = _dist(tmp_path)
    app = create_app(_settings(tmp_path, dist, openrouter_api_key="sk-or-test"))
    with TestClient(app) as client:
        response = client.get("/")
    assert response.status_code == 200
    assert "SPA" in response.text


def test_root_index_is_not_cached(tmp_path: Path) -> None:
    dist = _dist(tmp_path)
    app = create_app(_settings(tmp_path, dist, openrouter_api_key="sk-or-test"))
    with TestClient(app) as client:
        response = client.get("/")
    assert response.status_code == 200
    assert "no-store" in response.headers["cache-control"]


def test_static_index_is_not_cached(tmp_path: Path) -> None:
    dist = _dist(tmp_path)
    app = create_app(_settings(tmp_path, dist, openrouter_api_key="sk-or-test"))
    with TestClient(app) as client:
        response = client.get("/index.html")
    assert response.status_code == 200
    assert "no-store" in response.headers["cache-control"]


def test_static_assets_are_mounted(tmp_path: Path) -> None:
    dist = _dist(tmp_path)
    app = create_app(_settings(tmp_path, dist))
    with TestClient(app) as client:
        response = client.get("/assets/app.js")
    assert response.status_code == 200
    assert "console.log('ui')" in response.text


def test_api_still_wins_over_the_static_mount(tmp_path: Path) -> None:
    dist = _dist(tmp_path)
    app = create_app(_settings(tmp_path, dist))
    with TestClient(app) as client:
        response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_missing_frontend_returns_503_with_key(tmp_path: Path) -> None:
    app = create_app(
        _settings(
            tmp_path,
            tmp_path / "missing-dist",
            openrouter_api_key="sk-or-test",
        )
    )
    with TestClient(app) as client:
        response = client.get("/")
    assert response.status_code == 503
    assert "frontend has not been built" in response.text
