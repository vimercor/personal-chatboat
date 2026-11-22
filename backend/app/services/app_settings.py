"""Persisted app settings (currently the Enhance model and instruction)."""

import sqlite3
from datetime import UTC, datetime

from app.config import settings
from app.providers.openrouter import ENHANCE_INSTRUCTION

ENHANCE_MODEL_KEY = "enhance_model"
ENHANCE_PROMPT_KEY = "enhance_prompt"


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def get_enhance(conn: sqlite3.Connection) -> dict[str, str]:
    """Effective Enhance settings: stored overrides, else env/default values."""
    rows = conn.execute(
        "SELECT key, value FROM app_settings WHERE key IN (?, ?)",
        (ENHANCE_MODEL_KEY, ENHANCE_PROMPT_KEY),
    ).fetchall()
    stored = {str(row["key"]): str(row["value"]) for row in rows}
    return {
        "model": stored.get(ENHANCE_MODEL_KEY) or settings.enhance_model,
        "prompt": stored.get(ENHANCE_PROMPT_KEY) or ENHANCE_INSTRUCTION,
    }


def set_enhance(conn: sqlite3.Connection, model: str, prompt: str) -> dict[str, str]:
    """Upsert both Enhance settings and return the effective values."""
    now = _utc_now()
    for key, value in (
        (ENHANCE_MODEL_KEY, model),
        (ENHANCE_PROMPT_KEY, prompt),
    ):
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)"
            " ON CONFLICT(key) DO UPDATE SET value = excluded.value,"
            " updated_at = excluded.updated_at",
            (key, value, now),
        )
    conn.commit()
    return get_enhance(conn)


def clear_enhance(conn: sqlite3.Connection) -> dict[str, str]:
    """Delete stored Enhance overrides and return the effective defaults."""
    conn.execute(
        "DELETE FROM app_settings WHERE key IN (?, ?)",
        (ENHANCE_MODEL_KEY, ENHANCE_PROMPT_KEY),
    )
    conn.commit()
    return get_enhance(conn)
