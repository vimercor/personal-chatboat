"""Persisted app settings (Enhance model/instruction and allowed roots)."""

import os
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from app.config import settings
from app.providers.openrouter import ENHANCE_INSTRUCTION

ENHANCE_MODEL_KEY = "enhance_model"
ENHANCE_PROMPT_KEY = "enhance_prompt"
ALLOWED_ROOTS_KEY = "allowed_roots"
THEME_KEY = "theme"
OPENROUTER_API_KEY_KEY = "openrouter_api_key"
THEME_IDS = ("light", "dark-warm", "dark-neutral")
DEFAULT_THEME = "light"
COMPACTION_MODEL_KEY = "compaction_model"
SUGGESTIONS_MODEL_KEY = "suggestions_model"

# Extra roots saved in Settings, loaded at startup and on save so folder
# browsing sees them immediately without restarting the process.
_runtime_roots: tuple[Path, ...] = ()


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _set(conn: sqlite3.Connection, key: str, value: str) -> None:
    """Upsert one ``app_settings`` row."""
    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)"
        " ON CONFLICT(key) DO UPDATE SET value = excluded.value,"
        " updated_at = excluded.updated_at",
        (key, value, _utc_now()),
    )


def runtime_allowed_roots() -> tuple[Path, ...]:
    """Return the process-wide extra roots loaded from the database."""
    return _runtime_roots


def set_runtime_allowed_roots(roots: tuple[Path, ...] | list[Path]) -> None:
    """Replace the process-wide extra roots."""
    global _runtime_roots
    _runtime_roots = tuple(roots)


def get_allowed_roots(conn: sqlite3.Connection) -> list[str]:
    """Return the user-added workspace roots stored in ``app_settings``."""
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (ALLOWED_ROOTS_KEY,)
    ).fetchone()
    if row is None:
        return []
    return [part for part in str(row["value"]).split(os.pathsep) if part]


def set_allowed_roots(conn: sqlite3.Connection, roots: list[str]) -> list[str]:
    """Persist the user-added roots and update the process-wide cache."""
    _set(conn, ALLOWED_ROOTS_KEY, os.pathsep.join(roots))
    conn.commit()
    set_runtime_allowed_roots([Path(root) for root in roots])
    return get_allowed_roots(conn)


def load_allowed_roots(conn: sqlite3.Connection) -> None:
    """Load the persisted extra roots into the process-wide cache."""
    set_runtime_allowed_roots([Path(root) for root in get_allowed_roots(conn)])


def get_openrouter_key(
    conn: sqlite3.Connection, fallback: str | None = None
) -> str:
    """Effective OpenRouter key: the stored value, else *fallback*.

    A stored row wins even when it is empty: clearing the key writes an
    explicit tombstone so a cleared key does not fall back to the process
    environment. Only a missing row uses *fallback*.

    ``fallback`` defaults to the process-wide settings value; callers with a
    request-scoped Settings object pass it explicitly.
    """
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (OPENROUTER_API_KEY_KEY,)
    ).fetchone()
    if row is not None:
        return str(row["value"]).strip()
    return settings.openrouter_api_key if fallback is None else fallback


def set_openrouter_key(conn: sqlite3.Connection, key: str) -> str:
    """Store the key for immediate runtime use and return the stored value."""
    value = key.strip()
    if not value:
        raise ValueError("key must not be empty")
    _set(conn, OPENROUTER_API_KEY_KEY, value)
    conn.commit()
    return value


def clear_openrouter_key(conn: sqlite3.Connection) -> None:
    """Write an empty tombstone so a cleared key does not fall back."""
    _set(conn, OPENROUTER_API_KEY_KEY, "")
    conn.commit()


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
    _set(conn, ENHANCE_MODEL_KEY, model)
    _set(conn, ENHANCE_PROMPT_KEY, prompt)
    conn.commit()
    return get_enhance(conn)


# Model used for compaction summaries when the user hasn't picked one yet.
COMPACTION_MODEL_DEFAULT = "moonshotai/kimi-k2.5"


def get_compaction_model(conn: sqlite3.Connection) -> str:
    """Return the stored compaction model, or the default when unset."""
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (COMPACTION_MODEL_KEY,)
    ).fetchone()
    return str(row["value"]) if row is not None else COMPACTION_MODEL_DEFAULT


def set_compaction_model(conn: sqlite3.Connection, model: str) -> str:
    """Persist the compaction model and return it."""
    _set(conn, COMPACTION_MODEL_KEY, model)
    conn.commit()
    return model


def get_suggestions_model(conn: sqlite3.Connection) -> str:
    """Return the stored suggestions model, or '' (Auto) when unset."""
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (SUGGESTIONS_MODEL_KEY,)
    ).fetchone()
    return str(row["value"]) if row is not None else ""


def set_suggestions_model(conn: sqlite3.Connection, model: str) -> str:
    """Persist the suggestions model and return it."""
    _set(conn, SUGGESTIONS_MODEL_KEY, model)
    conn.commit()
    return model


def get_theme(conn: sqlite3.Connection) -> str:
    """Return the stored theme id, or the default when unset/unknown."""
    row = conn.execute(
        "SELECT value FROM app_settings WHERE key = ?", (THEME_KEY,)
    ).fetchone()
    stored = str(row["value"]) if row is not None else DEFAULT_THEME
    return stored if stored in THEME_IDS else DEFAULT_THEME


def set_theme(conn: sqlite3.Connection, theme: str) -> str:
    """Persist a known theme id; raises ``ValueError`` for anything else."""
    if theme not in THEME_IDS:
        allowed = ", ".join(THEME_IDS)
        raise ValueError(f"theme must be one of: {allowed}; got {theme!r}")
    _set(conn, THEME_KEY, theme)
    conn.commit()
    return theme


def clear_enhance(conn: sqlite3.Connection) -> dict[str, str]:
    """Delete stored Enhance overrides and return the effective defaults."""
    conn.execute(
        "DELETE FROM app_settings WHERE key IN (?, ?)",
        (ENHANCE_MODEL_KEY, ENHANCE_PROMPT_KEY),
    )
    conn.commit()
    return get_enhance(conn)
