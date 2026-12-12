"""Tests for the OpenRouter key lifecycle in app_settings."""

import sqlite3
from pathlib import Path

from app import db
from app.services import app_settings


def _conn(tmp_path: Path) -> sqlite3.Connection:
    db.ensure_initialized(tmp_path / "db.sqlite3")
    conn = sqlite3.connect(tmp_path / "db.sqlite3")
    conn.row_factory = sqlite3.Row
    return conn


def test_cleared_key_does_not_fall_back(tmp_path: Path) -> None:
    conn = _conn(tmp_path)
    try:
        app_settings.clear_openrouter_key(conn)
        assert app_settings.get_openrouter_key(conn, fallback="sk-or-fallback") == ""
    finally:
        conn.close()


def test_missing_key_uses_fallback(tmp_path: Path) -> None:
    conn = _conn(tmp_path)
    try:
        assert (
            app_settings.get_openrouter_key(conn, fallback="sk-or-fallback")
            == "sk-or-fallback"
        )
    finally:
        conn.close()
