"""Folder browsing and creation inside configured allowed roots.

Every path crossing this module is canonicalized with ``Path.resolve()`` (which
follows symlinks) and must stay inside one of the configured roots. The
workspace root is always implicitly allowed so a plain ``OPENCODE_WORKSPACE``
keeps working with no extra configuration.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from app.config import settings
from app.services import app_settings


class WorkspaceNotAllowedError(Exception):
    """The requested path resolves outside every allowed root."""


class WorkspaceNotFoundError(Exception):
    """The requested folder does not exist or is not a directory."""


class FolderExistsError(Exception):
    """A folder with the requested name already exists."""


class InvalidFolderNameError(Exception):
    """The requested folder name is empty, a path, or a traversal attempt."""


def allowed_roots(extra: tuple[Path, ...] = ()) -> tuple[Path, ...]:
    """Return the canonical allowed roots, including the workspace root.

    *extra* lets a caller implicitly allow its own workspace root (the
    OpenCode thread service does this so a plain ``OPENCODE_WORKSPACE``
    setting keeps working without listing it in ``OPENCODE_ALLOWED_ROOTS``).
    """
    roots: list[Path] = []
    for root in extra:
        resolved = Path(root).expanduser().resolve()
        if resolved not in roots:
            roots.append(resolved)
    for raw in app_settings.runtime_allowed_roots():
        root = Path(raw).expanduser().resolve()
        if root not in roots:
            roots.append(root)
    for raw in settings.opencode_allowed_roots:
        root = Path(raw).expanduser().resolve()
        if root not in roots:
            roots.append(root)
    workspace = Path(settings.opencode_workspace).expanduser().resolve()
    if workspace not in roots:
        roots.append(workspace)
    return tuple(roots)


def default_workspace() -> Path:
    """Return the canonical folder preselected for a new OpenCode session."""
    return Path(settings.opencode_workspace).expanduser().resolve()


def is_allowed(candidate: Path, extra: tuple[Path, ...] = ()) -> bool:
    """True when *candidate* (already resolved) lives inside an allowed root."""
    return any(
        candidate == root or candidate.is_relative_to(root)
        for root in allowed_roots(extra)
    )


def resolve_allowed(path: str | None, extra: tuple[Path, ...] = ()) -> Path:
    """Canonicalize *path* and require it to stay inside an allowed root.

    ``None`` selects the first allowed root; callers that want the workspace
    default pass it explicitly.
    """
    roots = allowed_roots(extra)
    candidate = Path(path).expanduser().resolve() if path else roots[0]
    if not is_allowed(candidate, extra):
        joined = ", ".join(str(root) for root in roots)
        raise WorkspaceNotAllowedError(
            f"path must be inside one of: {joined}; got {candidate}"
        )
    return candidate


def _require_directory(path: Path) -> Path:
    if not path.exists() or not path.is_dir():
        raise WorkspaceNotFoundError(f"folder does not exist: {path}")
    return path


def list_folders(path: str | None = None) -> dict[str, Any]:
    """List the directories directly inside *path* (hidden folders included)."""
    current = _require_directory(resolve_allowed(path))
    try:
        children = sorted(current.iterdir(), key=lambda item: item.name.lower())
    except OSError as exc:
        raise WorkspaceNotFoundError(f"cannot read folder {current}: {exc}") from exc

    entries = []
    for child in children:
        if not child.is_dir():
            continue
        # Skip symlinks that escape the allowed roots: they cannot be opened
        # as a workspace, so they must not be offered as an option.
        resolved = child.resolve()
        if is_allowed(resolved):
            entries.append({"name": child.name, "path": str(resolved)})
    parent = current.parent
    return {
        "path": str(current),
        "parent": str(parent) if parent != current and is_allowed(parent) else None,
        "roots": [str(root) for root in allowed_roots()],
        "entries": entries,
    }


def create_folder(parent: str, name: str) -> dict[str, str]:
    """Create one directory inside *parent* and return its descriptor."""
    clean = name.strip()
    if (
        not clean
        or clean in {".", ".."}
        or clean != Path(clean).name
        or os.sep in clean
        or (os.altsep and os.altsep in clean)
    ):
        raise InvalidFolderNameError(f"invalid folder name: {name!r}")

    base = _require_directory(resolve_allowed(parent))
    target = base / clean
    if target.exists():
        raise FolderExistsError(f"folder already exists: {target}")
    try:
        target.mkdir()
    except OSError as exc:
        raise InvalidFolderNameError(f"cannot create folder {target}: {exc}") from exc
    resolved = target.resolve()
    return {"name": resolved.name, "path": str(resolved)}
