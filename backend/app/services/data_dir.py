"""Bootstrap the app's ``data/`` directory and its ``manifest.json``.

``data/`` is the app's complete, copyable state: the SQLite database, dated
snapshots, and the markdown memory files. This module owns only the directory
skeleton and the manifest; the memory files themselves are seeded from
``app/memory_templates/`` by ``services.agent_memory`` when first written.
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from pathlib import Path

log = logging.getLogger(__name__)

# Bumped when the on-disk layout needs an additive migration.
MANIFEST_SCHEMA = 1
APP_NAME = "personal-chatbot"

# Shipped, tracked templates: ``backend/app/memory_templates``. Located from
# this file (``backend/app/services/data_dir.py`` -> ``parents[1]`` is
# ``backend/app``).
_TEMPLATES_DIR = Path(__file__).parents[1] / "memory_templates"
_TEMPLATE_NAMES = ("USER.md", "MEMORY.md", "PROJECT.md")


def manifest_path(data_dir: Path) -> Path:
    """Return the path of the manifest inside *data_dir*."""
    return Path(data_dir) / "manifest.json"


def ensure_data_dir(data_dir: Path) -> Path:
    """Create the data directory skeleton and manifest, then return *data_dir*.

    Idempotent: the manifest is written only when it is absent or its schema
    changes, so an existing file keeps its ``created`` value and any unknown
    keys.
    """
    data_dir = Path(data_dir)
    (data_dir / "backups").mkdir(parents=True, exist_ok=True)
    (data_dir / "memory" / "agents").mkdir(parents=True, exist_ok=True)
    (data_dir / "memory" / "projects").mkdir(parents=True, exist_ok=True)
    _ensure_manifest(data_dir)
    _check_templates()
    return data_dir


def _ensure_manifest(data_dir: Path) -> None:
    """Merge the current schema into the manifest, writing only if it changed."""
    path = manifest_path(data_dir)
    existing = _read_manifest(path)
    merged = dict(existing)
    merged.setdefault("created", datetime.now(UTC).isoformat())
    merged.setdefault("app", APP_NAME)
    merged["schema"] = MANIFEST_SCHEMA
    if merged == existing:
        return
    path.write_text(json.dumps(merged, indent=2) + "\n")


def _read_manifest(path: Path) -> dict[str, object]:
    """Return the manifest as a dict, or ``{}`` when absent or unreadable."""
    if not path.exists():
        return {}
    try:
        loaded = json.loads(path.read_text())
    except (OSError, ValueError):
        log.warning("ignoring unreadable manifest: %s", path)
        return {}
    return loaded if isinstance(loaded, dict) else {}


def _check_templates() -> None:
    """Warn about any shipped memory template that is missing."""
    for name in _TEMPLATE_NAMES:
        path = _TEMPLATES_DIR / name
        if not path.is_file():
            log.warning("memory template missing: %s", path)
