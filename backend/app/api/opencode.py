"""HTTP routes for OpenCode-backed threads and chat streaming."""

from __future__ import annotations

import hashlib
import os
import sqlite3
import subprocess
import threading
import time
from collections import OrderedDict
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Annotated, Any, Literal

import pydantic
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse, StreamingResponse

from app.api.runs import reject_if_busy, run_response, start_run
from app.db import get_db
from app.models import OpenCodeThreadCreate, Thread
from app.providers import opencode
from app.services import (
    agent_config,
    opencode_chat,
    opencode_state,
    run_manager,
    workspaces,
)
from app.services import opencode_threads as opencode_threads_service
from app.services import threads as threads_service
from app.services.opencode_chat import EmptyMessageError, RevertTargetError
from app.services.opencode_threads import (
    AgentNotAllowedError,
    OpenCodeThreadNotFoundError,
    WorkspaceNotAllowedError,
)

router = APIRouter(prefix="/api/opencode", tags=["opencode"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]

# Directory names never worth offering in the composer's at-file picker.
_SKIP_DIRS = frozenset(
    {
        ".git",
        "node_modules",
        ".venv",
        "venv",
        "__pycache__",
        ".mypy_cache",
        ".pytest_cache",
        "dist",
        "build",
        "target",
        ".next",
        ".turbo",
        "coverage",
    }
)
_MAX_WORKSPACE_FILES = 5000
_MAX_FILE_RESULTS = 20
MAX_PREVIEW_BYTES = 512 * 1024
BINARY_SNIFF_BYTES = 8192
_WORKSPACE_CACHE_TTL = 30.0
_WORKSPACE_CACHE_MAX_ENTRIES = 32
# workspace path -> (monotonic timestamp, relative paths, truncated), LRU order
_workspace_cache: OrderedDict[str, tuple[float, list[str], bool]] = OrderedDict()
_workspace_cache_lock = threading.Lock()


def clear_workspace_cache() -> None:
    """Drop every cached workspace listing (for example on project delete)."""
    with _workspace_cache_lock:
        _workspace_cache.clear()


def _workspace_listing(root: Path) -> tuple[list[str], bool]:
    """Return the (cached) relative file listing for *root*.

    The walk stops at ``_MAX_WORKSPACE_FILES``; ``truncated`` reports whether
    that cap was reached. A 30-second LRU cache keeps repeated keystrokes cheap
    without growing without bound.
    """
    key = str(root)
    now = time.monotonic()
    with _workspace_cache_lock:
        cached = _workspace_cache.get(key)
        if cached is not None:
            if now - cached[0] < _WORKSPACE_CACHE_TTL:
                _workspace_cache.move_to_end(key)
                return cached[1], cached[2]
            _workspace_cache.pop(key, None)

    files: list[str] = []
    truncated = False
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(name for name in dirnames if name not in _SKIP_DIRS)
        for name in sorted(filenames):
            relative = os.path.relpath(os.path.join(dirpath, name), root)
            files.append(relative.replace(os.sep, "/"))
            if len(files) >= _MAX_WORKSPACE_FILES:
                truncated = True
                break
        if truncated:
            break

    files.sort()
    with _workspace_cache_lock:
        _workspace_cache[key] = (now, files, truncated)
        _workspace_cache.move_to_end(key)
        while len(_workspace_cache) > _WORKSPACE_CACHE_MAX_ENTRIES:
            _workspace_cache.popitem(last=False)
    return files, truncated


_GIT_TIMEOUT = 5.0
_MAX_STATUS_FILES = 2000
_MAX_CHURN_FILE_BYTES = 512 * 1024
_MAX_CHURN_LINES = 50_000
# Bound the total untracked churn work per git-status call: at most this many
# bytes are read across untracked files, and at most this many files are
# considered (empty files consume no byte budget).
_MAX_UNTRACKED_CHURN_TOTAL_BYTES = 2 * 1024 * 1024
_MAX_UNTRACKED_CHURN_FILES = 500
_GIT_STATUS_CACHE_TTL = 2.0
_GIT_STATUS_CACHE_MAX_ENTRIES = 64
# workspace path -> (monotonic timestamp, HEAD/index signature, payload),
# LRU order. Guarded by a lock like the workspace cache.
_git_status_cache: OrderedDict[
    str, tuple[float, tuple[object, ...] | None, dict[str, Any]]
] = OrderedDict()
_git_status_cache_lock = threading.Lock()


def clear_git_status_cache() -> None:
    """Drop every cached git status payload (for example on project delete)."""
    with _git_status_cache_lock:
        _git_status_cache.clear()


def _run_git(workspace: Path, args: list[str]) -> subprocess.CompletedProcess[bytes]:
    cmd = [
        "git",
        "--no-pager",
        "--literal-pathspecs",
        "--no-optional-locks",
        "-C",
        str(workspace),
        *args,
    ]
    try:
        return subprocess.run(cmd, capture_output=True, timeout=_GIT_TIMEOUT)
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="git is not installed",
        ) from exc
    except subprocess.TimeoutExpired as exc:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail=f"git timed out after {_GIT_TIMEOUT:g}s",
        ) from exc


def _git_toplevel(workspace: Path) -> Path | None:
    """Return the repository root above *workspace*, or ``None`` if not a repo."""
    result = _run_git(workspace, ["rev-parse", "--show-toplevel"])
    if result.returncode != 0:
        return None
    top = result.stdout.decode().strip()
    return Path(top) if top else None


def _git_dir(repo: Path) -> Path | None:
    """Return the git directory for *repo*, handling linked worktree files."""
    dotgit = repo / ".git"
    if dotgit.is_dir():
        return dotgit
    if dotgit.is_file():
        try:
            raw = dotgit.read_text(encoding="utf-8", errors="replace").strip()
        except OSError:
            return None
        prefix = "gitdir:"
        if raw.startswith(prefix):
            target = raw[len(prefix) :].strip()
            if target:
                path = Path(target)
                if not path.is_absolute():
                    path = (repo / path).resolve()
                return path
    return None


def _git_common_dir(git_dir: Path) -> Path:
    """Return the shared git directory, resolving a worktree's ``commondir``."""
    try:
        raw = (git_dir / "commondir").read_text(
            encoding="utf-8", errors="replace"
        ).strip()
    except OSError:
        return git_dir
    if not raw:
        return git_dir
    path = Path(raw)
    if not path.is_absolute():
        path = (git_dir / path).resolve()
    return path


def _git_status_signature(repo: Path | None) -> tuple[object, ...] | None:
    """Return a cheap signature that changes when HEAD or the index changes.

    Reads filesystem metadata only (no git subprocess), so cache hits stay
    free. Returns ``None`` when the git metadata cannot be read, in which case
    the caller simply recomputes.
    """
    if repo is None:
        return None
    git_dir = _git_dir(repo)
    if git_dir is None:
        return None
    common = _git_common_dir(git_dir)
    try:
        head_path = git_dir / "HEAD"
        head_stat = head_path.stat()
        head_raw = head_path.read_bytes()
    except OSError:
        return None
    try:
        index_stat = (git_dir / "index").stat()
        index_sig: tuple[object, ...] = (
            "index",
            index_stat.st_mtime_ns,
            index_stat.st_size,
        )
    except OSError:
        index_sig = ("index", None)
    parts: list[object] = [
        ("head", head_raw, head_stat.st_mtime_ns, head_stat.st_size),
        index_sig,
    ]
    head_text = head_raw.decode("utf-8", errors="replace").strip()
    if head_text.startswith("ref:"):
        ref = head_text[4:].strip()
        if ref:
            for base in (git_dir, common):
                ref_path = base / ref
                try:
                    ref_stat = ref_path.stat()
                    ref_raw = ref_path.read_bytes()
                except OSError:
                    continue
                parts.append(
                    (
                        "ref",
                        str(ref_path),
                        ref_stat.st_mtime_ns,
                        ref_stat.st_size,
                        ref_raw,
                    )
                )
                break
            else:
                packed = common / "packed-refs"
                try:
                    packed_stat = packed.stat()
                    parts.append(
                        ("packed-refs", packed_stat.st_mtime_ns, packed_stat.st_size)
                    )
                except OSError:
                    parts.append(("packed-refs", None))
    return tuple(parts)


def _cached_git_status(workspace: Path) -> dict[str, Any] | None:
    """Return a fresh cached status payload for *workspace*, or ``None``."""
    key = str(workspace)
    with _git_status_cache_lock:
        cached = _git_status_cache.get(key)
        if cached is None:
            return None
        timestamp, signature, payload = cached
        if time.monotonic() - timestamp >= _GIT_STATUS_CACHE_TTL:
            _git_status_cache.pop(key, None)
            return None
        if signature is None:
            _git_status_cache.move_to_end(key)
            return payload
    try:
        repo_raw = payload.get("repo")
        current = _git_status_signature(Path(repo_raw) if repo_raw else None)
    except Exception:  # noqa: BLE001 - cache validation must never fail status
        return None
    if current is not None and current == signature:
        with _git_status_cache_lock:
            if key in _git_status_cache:
                _git_status_cache.move_to_end(key)
        return payload
    return None


def _remember_git_status(
    workspace: Path, signature: tuple[object, ...] | None, payload: dict[str, Any]
) -> None:
    key = str(workspace)
    with _git_status_cache_lock:
        _git_status_cache[key] = (time.monotonic(), signature, payload)
        _git_status_cache.move_to_end(key)
        while len(_git_status_cache) > _GIT_STATUS_CACHE_MAX_ENTRIES:
            _git_status_cache.popitem(last=False)


def _git_branch(workspace: Path) -> str | None:
    """Return the checked-out branch, or the short HEAD sha when detached."""
    try:
        result = _run_git(workspace, ["rev-parse", "--abbrev-ref", "HEAD"])
        if result.returncode == 0:
            name = result.stdout.decode().strip()
            if name and name != "HEAD":
                return name
        head = _run_git(workspace, ["rev-parse", "--short", "HEAD"])
        if head.returncode == 0:
            sha = head.stdout.decode().strip()
            if sha:
                return sha
    except Exception:  # noqa: BLE001 - branch is optional, status must not fail
        pass
    return None


def _status_letter(xy: str) -> str:
    """Collapse a porcelain ``XY`` pair into one list letter."""
    if xy[0] in "U" or xy[1] in "U" or xy in {"AA", "DD"}:
        return "C"
    if "D" in xy:
        return "D"
    if xy[0] == "A":
        return "A"
    if xy == "??":
        return "U"
    return "M"


def _workspace_relative(status_path: str, workspace: Path, repo: Path) -> str | None:
    """Map a repo-relative status path into the workspace, or ``None`` if outside."""
    path = Path(status_path)
    if path.is_absolute():
        return None
    try:
        return (repo / path).relative_to(workspace).as_posix()
    except ValueError:
        return None


def _sides_text(
    workspace: Path, rel: str, resolved: Path, *, in_head: bool, deleted: bool
) -> tuple[str | None, str | None, bool, bool]:
    """Return ``(head, worktree, binary, sides_truncated)`` for one path.

    A missing side is ``None`` on its own: a deleted file still carries its
    ``HEAD`` text, and the caller falls back to rows because the worktree side
    is absent. Content failures — a NUL in the first bytes, more than
    ``MAX_PREVIEW_BYTES``, or text that is not UTF-8 — null *both* sides, so a
    caller can never compare half a file with a whole one.
    """
    head_raw: bytes | None = None
    work_raw: bytes | None = None
    if in_head:
        shown = _run_git(workspace, ["show", f"HEAD:{rel}"])
        if shown.returncode == 0:
            head_raw = shown.stdout
    if not deleted:
        try:
            work_raw = resolved.read_bytes()
        except OSError:
            work_raw = None

    sides = [side for side in (head_raw, work_raw) if side is not None]
    binary = any(b"\x00" in side[:BINARY_SNIFF_BYTES] for side in sides)
    oversized = any(len(side) > MAX_PREVIEW_BYTES for side in sides)
    if binary or oversized:
        return None, None, binary, oversized
    try:
        head = None if head_raw is None else head_raw.decode("utf-8")
        worktree = None if work_raw is None else work_raw.decode("utf-8")
    except UnicodeDecodeError:
        return None, None, False, False
    return head, worktree, False, False


def _git_diff_text(
    workspace: Path, rel: str, *, in_head: bool, exists: bool
) -> str:
    """Return the unified diff of *rel* against HEAD, or against /dev/null."""
    if in_head:
        result = _run_git(workspace, ["diff", "HEAD", "--", rel])
        if result.returncode != 0:
            detail = result.stderr.decode("utf-8", errors="replace").strip()[-500:]
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=detail or "git diff failed",
            )
        return result.stdout.decode("utf-8", errors="replace")
    if not exists:
        # Not in HEAD and absent on disk: nothing to show.
        return ""
    result = _run_git(workspace, ["diff", "--no-index", "--", "/dev/null", rel])
    # A difference exits 1; an unreadable path also exits 1 but prints nothing,
    # so only non-empty output is trustworthy here.
    if result.returncode not in (0, 1) or (result.returncode != 0 and not result.stdout):
        detail = result.stderr.decode("utf-8", errors="replace").strip()[-500:]
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=detail or "git diff failed",
        )
    return result.stdout.decode("utf-8", errors="replace")


class OpenCodeChatRequest(pydantic.BaseModel):
    """Body for one OpenCode-backed chat turn."""

    thread_id: int
    text: str


class PermissionReplyRequest(pydantic.BaseModel):
    """Answer to a pending OpenCode permission request."""

    request_id: str
    decision: Literal["once", "always", "reject"]


class FormReplyRequest(pydantic.BaseModel):
    """Answer to a pending OpenCode question form, one value per field key."""

    form_id: str
    answer: dict[str, Any]


class FormCancelRequest(pydantic.BaseModel):
    """Dismiss a pending OpenCode question form without answering it."""

    form_id: str


class OpenCodeRedoRequest(pydantic.BaseModel):
    """Redo an OpenCode reply, keyed by its local assistant message id."""

    message_id: int


class OpenCodeContinueRequest(pydantic.BaseModel):
    """Body for continuing a stopped reply."""

    message_id: int


class OpenCodeEditRequest(pydantic.BaseModel):
    """Edit an OpenCode user message and regenerate from its text."""

    message_id: int
    text: str


class OpenCodeForkRequest(pydantic.BaseModel):
    """Fork an OpenCode thread at a local message id."""

    message_id: int


class OpenCodeAgentRequest(pydantic.BaseModel):
    """Switch the active agent for an OpenCode session."""

    agent: str


class OpenCodeModelRequest(pydantic.BaseModel):
    """Switch the active model for an OpenCode session."""

    model: str


class OpenCodeCommandRequest(pydantic.BaseModel):
    """Run a registered slash command in an OpenCode session."""

    name: str
    text: str = ""


class OpenCodeSkillRequest(pydantic.BaseModel):
    """Activate a registered skill in an OpenCode session, with optional text."""

    skill_id: str
    text: str = ""


class OpenCodeDeleteRequest(pydantic.BaseModel):
    """Delete a local message and everything after it."""

    message_id: int


class FolderCreateRequest(pydantic.BaseModel):
    """Create one folder inside an allowed parent directory."""

    parent: str
    name: str


class PermissionRuleRequest(pydantic.BaseModel):
    """One validated permission rule."""

    action: str = pydantic.Field(min_length=1)
    resource: str = pydantic.Field(min_length=1)
    effect: Literal["allow", "ask", "deny"]


class AgentUpdateRequest(pydantic.BaseModel):
    """Update one of the chatbot's editable OpenCode agents."""

    description: str | None = None
    system: str | None = None
    model: str
    variant: str | None = None
    permissions: list[PermissionRuleRequest] | None = None
    steps: int | None = None


class WorkspaceFileResponse(pydantic.BaseModel):
    """One guarded workspace file preview."""

    path: str
    content: str
    size: int
    binary: bool
    too_large: bool
    # Content hash of what was returned; absent when there is no content.
    revision: str | None = None
    writable: bool = True
    read_only_reason: Literal["binary", "too_large", "symlink"] | None = None


class WorkspaceWriteRequest(pydantic.BaseModel):
    """Save one workspace file over the revision its text was built on."""

    thread_id: int
    path: str
    content: str
    # ``None`` means "expect the file to be absent".
    revision: str | None


def _split_model(model: str) -> tuple[str, str, str | None]:
    """Split ``provider/model#variant`` into ``(providerID, modelID, variant)``.

    OpenRouter model IDs themselves contain a slash (``deepseek/...``), so only
    the first slash separates the provider. The variant follows ``#``.
    """
    selector, _, variant = model.partition("#")
    provider, sep, model_id = selector.partition("/")
    if not sep or not provider or not model_id:
        raise ValueError("model must be formatted as provider/model[#variant]")
    return provider, model_id, variant or None


def _model_ref(model: str) -> dict[str, Any]:
    """Build the ``Model.Ref`` body for a ``provider/model[#variant]`` selector."""
    provider, model_id, variant = _split_model(model)
    ref: dict[str, Any] = {"id": model_id, "providerID": provider}
    if variant:
        ref["variant"] = variant
    return ref


@router.get("/config")
async def opencode_config() -> dict:
    """Expose workspace roots and the chatbot's editable agents."""
    workspace = str(workspaces.default_workspace())
    return {
        "workspace": workspace,
        "default_workspace": workspace,
        "allowed_roots": [str(root) for root in workspaces.allowed_roots()],
        "agents": agent_config.list_chat_agents(),
        "default_agent": agent_config.DEFAULT_CHAT_AGENT,
    }


@router.get("/agents")
async def list_chat_agents() -> dict:
    """List the chatbot's editable agent copies."""
    agents = [
        agent
        for name in sorted(agent_config.CHAT_AGENTS)
        for agent in [agent_config.read_agent(name)]
        if agent is not None
    ]
    return {"agents": agents}


def _known_agent(name: str) -> dict:
    if name not in agent_config.CHAT_AGENTS:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="unknown agent")
    agent = agent_config.read_agent(name)
    if agent is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="agent not found")
    return agent


@router.get("/agents/{name}")
async def get_chat_agent(name: str) -> dict:
    """Return one editable agent, including its prompt."""
    return _known_agent(name)


@router.post("/agents/{name}/reset")
async def reset_chat_agent(name: str) -> dict:
    """Recreate one agent copy from its live OpenCode source agent."""
    if name not in agent_config.CHAT_AGENTS:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="unknown agent")
    source = name.removesuffix("-chat")
    try:
        agents = await opencode.list_agents()
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    info = next((item for item in agents if item.get("id") == source), None)
    if info is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"source agent {source!r} not found",
        )
    return agent_config.write_agent(
        name,
        {
            "description": info.get("description") or f"{source} (chat copy)",
            "mode": "primary",
            "hidden": True,
            "model": agent_config.CHAT_MODEL,
            "variant": agent_config.CHAT_AGENTS[name],
            "permissions": info.get("permissions") or [],
            "steps": info.get("steps"),
            "system": info.get("system") or "",
        },
    )


@router.put("/agents/{name}")
async def update_chat_agent(name: str, body: AgentUpdateRequest) -> dict:
    """Validate and persist one editable agent to its Markdown file."""
    current = _known_agent(name)

    # Only validate model/variant against the live catalog when they actually
    # changed: prompt/description-only edits must not require OpenCode to be up.
    new_variant = body.variant or None
    if body.model != current["model"] or new_variant != (current["variant"] or None):
        try:
            models = await opencode.list_models()
        except opencode.OpenCodeError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
            ) from exc

        match = next(
            (
                item
                for item in models
                if f"{item.get('providerID')}/{item.get('modelID') or item.get('id')}"
                == body.model
            ),
            None,
        )
        if match is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"unknown model: {body.model}",
            )
        variants = {
            variant.get("id")
            for variant in (match.get("variants") or [])
            if isinstance(variant, dict)
        }
        if new_variant and new_variant not in variants:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"unknown variant for {body.model}: {new_variant}",
            )

    return agent_config.write_agent(
        name,
        {
            "description": current["description"]
            if body.description is None
            else body.description,
            "mode": "primary",
            "hidden": True,
            "model": body.model,
            "variant": body.variant,
            "permissions": current["permissions"]
            if body.permissions is None
            else [rule.model_dump() for rule in body.permissions],
            "steps": current["steps"] if body.steps is None else body.steps,
            "system": current["system"] if body.system is None else body.system,
        },
    )


@router.get("/folders")
async def list_folders(path: str | None = None) -> dict:
    """List directories inside an allowed root for the folder picker."""
    try:
        return workspaces.list_folders(path)
    except workspaces.WorkspaceNotAllowedError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    except workspaces.WorkspaceNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)
        ) from exc


@router.post("/folders", status_code=status.HTTP_201_CREATED)
async def create_folder(body: FolderCreateRequest) -> dict:
    """Create a folder inside an allowed parent directory."""
    try:
        return workspaces.create_folder(body.parent, body.name)
    except workspaces.WorkspaceNotAllowedError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    except workspaces.InvalidFolderNameError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    except workspaces.WorkspaceNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)
        ) from exc
    except workspaces.FolderExistsError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc


@router.get("/workspace/files")
async def list_workspace_files(conn: Conn, thread_id: int, q: str = "") -> dict:
    """Search the current thread workspace's files for the at-file picker."""
    try:
        mapping = opencode_threads_service.validate_chat(conn, thread_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    root = Path(mapping["workspace"])
    files, truncated = _workspace_listing(root)
    needle = q.strip().lower()
    matches = [path for path in files if needle in path.lower()] if needle else files
    return {
        "workspace": str(root),
        "files": matches[:_MAX_FILE_RESULTS],
        "truncated": truncated,
    }


@router.get("/workspace/listing")
def workspace_listing(thread_id: int, conn: Conn) -> dict[str, Any]:
    """Return the full flat file listing for a thread's workspace."""
    row = opencode_threads_service.get_opencode_thread(conn, thread_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Thread {thread_id} is not backed by an OpenCode session.",
        )
    root = Path(str(row["workspace"])).expanduser().resolve()
    files, truncated = _workspace_listing(root)
    return {"workspace": str(root), "files": files, "truncated": truncated}


def _is_env_file(name: str) -> bool:
    return name == ".env" or name.startswith(".env.")


def _guarded_path(workspace: Path, path: str) -> tuple[str, Path]:
    """Validate *path* inside *workspace* and return ``(relative, resolved)``.

    Refuses absolute paths, ``..``, skipped directories and ``.env`` files
    both by name and by resolved target, and anything that escapes the
    workspace once symlinks are followed.
    """
    relative = path.strip()
    if not relative or Path(relative).is_absolute():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="path must be relative"
        )
    parts = Path(relative).parts
    if ".." in parts or any(part in _SKIP_DIRS for part in parts):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="path is not allowed"
        )
    if _is_env_file(Path(relative).name):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=".env files are not available in the editor",
        )
    candidate = (workspace / relative).resolve()
    # Re-check after resolving so a symlink with an innocuous name cannot
    # expose a .env target.
    if _is_env_file(candidate.name):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=".env files are not available in the editor",
        )
    if not workspaces.is_allowed(candidate, extra=(workspace,)):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="path escapes the workspace",
        )
    # Re-check the resolved target so a symlink with an innocuous name cannot
    # enter a skipped directory (for example notes.txt -> .git/config).
    try:
        resolved_parts = candidate.relative_to(workspace).parts
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="path escapes the workspace",
        ) from exc
    if any(part in _SKIP_DIRS for part in resolved_parts):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="path is not allowed"
        )
    return relative, candidate


def _parse_numstat_z(output: bytes) -> dict[str, tuple[int, int]]:
    """Parse ``git diff --numstat -z`` into ``{repo_path: (additions, deletions)}``.

    Binary entries report ``-`` counts and are skipped so their churn stays
    absent. Rename/copy records carry an empty path followed by two NUL paths;
    skip them gracefully (status itself runs with ``--no-renames``).
    """
    counts: dict[str, tuple[int, int]] = {}
    fields = output.split(b"\0")
    index = 0
    while index < len(fields):
        record = fields[index]
        index += 1
        if not record:
            continue
        parts = record.split(b"\t", 2)
        if len(parts) != 3:
            continue
        added_raw, deleted_raw, path_raw = parts
        if not path_raw:
            if index + 1 >= len(fields):
                break
            index += 2
            continue
        try:
            added = int(added_raw)
            deleted = int(deleted_raw)
            path = path_raw.decode("utf-8")
        except (ValueError, UnicodeDecodeError):
            continue
        counts[path] = (added, deleted)
    return counts


def _untracked_churn(path: Path) -> tuple[int, int] | None:
    """Return ``(lines, 0)`` for a small text file, or ``None`` to omit churn."""
    try:
        if path.stat().st_size > _MAX_CHURN_FILE_BYTES:
            return None
        data = path.read_bytes()
    except OSError:
        return None
    if b"\x00" in data[:BINARY_SNIFF_BYTES]:
        return None
    lines = data.count(b"\n") + (1 if data and not data.endswith(b"\n") else 0)
    if lines > _MAX_CHURN_LINES:
        return None
    return lines, 0


def _churn_counts(
    workspace: Path, repo: Path, entries: list[tuple[str, str]]
) -> tuple[dict[str, tuple[int, int]], bool]:
    """Return ``({workspace_relative_path: (additions, deletions)}, truncated)``.

    ``entries`` holds ``(relative_path, porcelain_xy)`` pairs. Tracked churn
    comes from one numstat diff against HEAD; untracked files are counted
    directly. ``truncated`` is True when the total byte or file budget stopped
    counting untracked files early. Any failure leaves those fields absent
    instead of failing status.
    """
    counts: dict[str, tuple[int, int]] = {}
    try:
        result = _run_git(
            workspace,
            ["diff", "--numstat", "-z", "--no-renames", "HEAD", "--"],
        )
        if result.returncode == 0:
            for repo_path, count in _parse_numstat_z(result.stdout).items():
                relative = _workspace_relative(repo_path, workspace, repo)
                if relative is not None:
                    counts[relative] = count
    except Exception:  # noqa: BLE001 - churn is optional, status must not fail
        pass
    remaining = _MAX_UNTRACKED_CHURN_TOTAL_BYTES
    considered = 0
    churn_truncated = False
    for relative, xy in entries:
        if xy != "??":
            continue
        if remaining <= 0 or considered >= _MAX_UNTRACKED_CHURN_FILES:
            churn_truncated = True
            break
        path = workspace / relative
        try:
            size = path.stat().st_size
        except OSError:
            continue
        if size > _MAX_CHURN_FILE_BYTES:
            continue
        if size > remaining:
            churn_truncated = True
            break
        remaining -= size
        considered += 1
        untracked = _untracked_churn(path)
        if untracked is not None:
            counts[relative] = untracked
    return counts, churn_truncated


def _git_status_payload(workspace: Path) -> dict[str, Any]:
    """Compute one workspace's git status and churn payload."""
    repo = _git_toplevel(workspace)
    if repo is None:
        return {
            "workspace": str(workspace),
            "repo": None,
            "branch": None,
            "is_repo": False,
            "files": [],
            "truncated": False,
            "churnTruncated": False,
        }

    result = _run_git(
        workspace,
        ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"],
    )
    raw_entries: list[tuple[str, str, str]] = []
    for entry in result.stdout.split(b"\0"):
        if not entry:
            continue
        status_xy = entry[:2].decode()
        status_path = entry[3:].decode()
        relative = _workspace_relative(status_path, workspace, repo)
        if relative is None:
            continue
        parts = Path(relative).parts
        if _is_env_file(Path(relative).name) or any(
            part in _SKIP_DIRS for part in parts
        ):
            continue
        raw_entries.append((relative, status_xy, _status_letter(status_xy)))

    raw_entries.sort(key=lambda item: item[0])
    truncated = len(raw_entries) > _MAX_STATUS_FILES
    visible = raw_entries[:_MAX_STATUS_FILES]
    churn, churn_truncated = _churn_counts(
        workspace, repo, [(rel, xy) for rel, xy, _ in visible]
    )
    files: list[dict[str, Any]] = []
    for relative, _, letter in visible:
        item: dict[str, Any] = {"path": relative, "status": letter}
        counts = churn.get(relative)
        if counts is not None:
            item["additions"], item["deletions"] = counts
        files.append(item)
    return {
        "workspace": str(workspace),
        "repo": str(repo),
        "branch": _git_branch(workspace),
        "is_repo": True,
        "files": files,
        "truncated": truncated,
        "churnTruncated": churn_truncated,
    }


@router.get("/git/status")
def git_status(
    thread_id: int, conn: Conn, refresh: bool = False
) -> dict[str, Any]:
    """List a thread workspace's changed files, read-only, against HEAD."""
    row = opencode_threads_service.get_opencode_thread(conn, thread_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Thread {thread_id} is not backed by an OpenCode session.",
        )
    workspace = Path(str(row["workspace"])).expanduser().resolve()
    if not refresh:
        try:
            cached = _cached_git_status(workspace)
        except Exception:  # noqa: BLE001 - cache must never break status
            cached = None
        if cached is not None:
            return cached
    payload = _git_status_payload(workspace)
    try:
        signature = (
            _git_status_signature(Path(str(payload["repo"])))
            if payload.get("is_repo") and payload.get("repo")
            else None
        )
        _remember_git_status(workspace, signature, payload)
    except Exception:  # noqa: BLE001 - caching must never break status
        pass
    return payload


@router.get("/git/diff")
def git_diff(thread_id: int, path: str, conn: Conn) -> dict[str, Any]:
    """Return one workspace file's unified diff against HEAD, read-only."""
    row = opencode_threads_service.get_opencode_thread(conn, thread_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Thread {thread_id} is not backed by an OpenCode session.",
        )
    workspace = Path(str(row["workspace"])).expanduser().resolve()
    repo_root = _git_toplevel(workspace)
    if repo_root is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="not a git repository"
        )
    rel, resolved = _guarded_path(workspace, path)
    deleted = not resolved.is_file()
    has_head = _run_git(workspace, ["rev-parse", "--verify", "HEAD"]).returncode == 0
    in_head = has_head and bool(
        _run_git(workspace, ["ls-tree", "--name-only", "HEAD", "--", rel]).stdout.strip()
    )
    patch = _git_diff_text(workspace, rel, in_head=in_head, exists=not deleted)
    truncated = len(patch) > MAX_PREVIEW_BYTES
    if truncated:
        patch = patch[:MAX_PREVIEW_BYTES]
    head, worktree, binary, sides_truncated = _sides_text(
        workspace, rel, resolved, in_head=in_head, deleted=deleted
    )
    return {
        "path": rel,
        "patch": patch,
        "truncated": truncated,
        "deleted": deleted,
        "head": head,
        "worktree": worktree,
        "binary": binary,
        "sides_truncated": sides_truncated,
    }


def _revision(data: bytes) -> str:
    """Hash the bytes a read returned, so a save can detect stale content."""
    return hashlib.sha256(data).hexdigest()


def _revision_of(raw: bytes | None) -> str | None:
    """Hash an optional disk state; ``None`` means the file is absent."""
    return None if raw is None else _revision(raw)


def _current_bytes(resolved: Path) -> bytes | None:
    """Return the file's raw bytes, or ``None`` when nothing is there to save over."""
    if not resolved.is_file():
        return None
    return resolved.read_bytes()


def _conflict_payload(raw: bytes | None) -> dict[str, Any]:
    """Describe the disk's current state so the client can offer a choice.

    The revision is always reported — a hash costs nothing — but the content
    is withheld whenever it could not be shown in the editor.
    """
    if raw is None:
        return {
            "detail": "file changed on disk",
            "revision": None,
            "size": 0,
            "content": None,
            "binary": False,
            "too_large": False,
            "deleted": True,
        }
    binary = b"\x00" in raw[:BINARY_SNIFF_BYTES]
    too_large = len(raw) > MAX_PREVIEW_BYTES
    content: str | None = None
    if not binary and not too_large:
        try:
            content = raw.decode("utf-8")
        except UnicodeDecodeError:
            # Undecodable bytes are as uneditable as a null byte.
            binary = True
    return {
        "detail": "file changed on disk",
        "revision": _revision(raw),
        "size": len(raw),
        "content": content,
        "binary": binary,
        "too_large": too_large,
        "deleted": False,
    }


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    """Replace *path* with *data* through a sibling temp file.

    Readers never see a partial file, and a failed write leaves the original
    untouched with no temp file behind.
    """
    tmp = path.with_name(f".{path.name}.tmp")
    try:
        tmp.write_bytes(data)
        if path.exists():
            os.chmod(tmp, path.stat().st_mode)
        os.replace(tmp, path)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


def _read_only_reason(
    workspace: Path, relative: str, data: bytes, size: int
) -> Literal["binary", "too_large", "symlink"] | None:
    """Say why *relative* must not be saved, or ``None`` when it is writable.

    Symlinks are checked first: a symlink to a binary is still a symlink.
    """
    if (workspace / relative).is_symlink():
        return "symlink"
    if b"\x00" in data[:BINARY_SNIFF_BYTES]:
        return "binary"
    if size > MAX_PREVIEW_BYTES:
        return "too_large"
    return None


@router.get("/workspace/file", response_model=WorkspaceFileResponse)
def workspace_file(thread_id: int, path: str, conn: Conn) -> WorkspaceFileResponse:
    """Read one text file from a thread's workspace, with path guards."""
    row = opencode_threads_service.get_opencode_thread(conn, thread_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Thread {thread_id} is not backed by an OpenCode session.",
        )
    workspace = Path(str(row["workspace"])).expanduser().resolve()
    relative, candidate = _guarded_path(workspace, path)
    if candidate.is_dir():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="path is a directory"
        )
    try:
        if not candidate.is_file():
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="file not found"
            )
        size = candidate.stat().st_size
    except OSError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="file not found"
        ) from exc
    if size > MAX_PREVIEW_BYTES:
        return WorkspaceFileResponse(
            path=relative,
            content="",
            size=size,
            binary=False,
            too_large=True,
            writable=False,
            read_only_reason=_read_only_reason(workspace, relative, b"", size),
        )
    try:
        data = candidate.read_bytes()
    except OSError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="file not found"
        ) from exc
    if b"\x00" in data[:BINARY_SNIFF_BYTES]:
        return WorkspaceFileResponse(
            path=relative,
            content="",
            size=size,
            binary=True,
            too_large=False,
            writable=False,
            read_only_reason=_read_only_reason(workspace, relative, data, size),
        )
    try:
        content = data.decode("utf-8")
    except UnicodeDecodeError:
        # Undecodable bytes are as uneditable as a null byte; keep the
        # response's reason honest so the pane never offers to save "".
        return WorkspaceFileResponse(
            path=relative,
            content="",
            size=size,
            binary=True,
            too_large=False,
            writable=False,
            read_only_reason=_read_only_reason(workspace, relative, data, size)
            or "binary",
        )
    reason = _read_only_reason(workspace, relative, data, size)
    return WorkspaceFileResponse(
        path=relative,
        content=content,
        size=size,
        binary=False,
        too_large=False,
        revision=_revision(data),
        writable=reason is None,
        read_only_reason=reason,
    )


@router.put("/workspace/file", response_model=None)
def write_workspace_file(
    body: WorkspaceWriteRequest, conn: Conn
) -> WorkspaceFileResponse | JSONResponse:
    """Save a file only while the disk still matches the client's revision.

    A file that became binary, oversized or deleted on disk is a ``409`` with
    the disk's state, never a ``400``: the user deserves the choice.
    """
    row = opencode_threads_service.get_opencode_thread(conn, body.thread_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Thread {body.thread_id} is not backed by an OpenCode session.",
        )
    workspace = Path(str(row["workspace"])).expanduser().resolve()
    relative, candidate = _guarded_path(workspace, body.path)
    if candidate.is_dir():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="path is a directory"
        )
    # The guard resolves symlinks, so ask the unresolved path. The client's
    # ``writable`` flag is not the guard: a save must refuse this on its own.
    if (workspace / relative).is_symlink():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="path is a symlink"
        )

    raw = _current_bytes(candidate)
    if _revision_of(raw) != body.revision:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT, content=_conflict_payload(raw)
        )

    # Adopt the client's text verbatim: no newline or encoding rewriting.
    data = body.content.encode("utf-8")
    # Re-hash immediately before the rename so the window a concurrent writer
    # can slip through stays microseconds. Best-effort CAS, not a true one:
    # there is no lock shared with the assistant.
    raw = _current_bytes(candidate)
    if _revision_of(raw) != body.revision:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT, content=_conflict_payload(raw)
        )
    _atomic_write_bytes(candidate, data)

    reason = _read_only_reason(workspace, relative, data, len(data))
    return WorkspaceFileResponse(
        path=relative,
        content=body.content,
        size=len(data),
        binary=reason == "binary",
        too_large=reason == "too_large",
        revision=_revision(data),
        writable=reason is None,
        read_only_reason=reason,
    )


@router.get("/info")
async def server_info() -> dict:
    """Expose the local OpenCode server's version/capabilities."""
    try:
        return await opencode.info()
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc


def _context_window(item: dict[str, Any]) -> int | None:
    """Return the model's positive context window from ``limit.context``."""
    limit = item.get("limit")
    if not isinstance(limit, dict):
        return None
    context = limit.get("context")
    if isinstance(context, int) and not isinstance(context, bool) and context > 0:
        return context
    return None


@router.get("/models")
async def list_models() -> dict:
    """List the server's chat models as ``provider/model`` ids."""
    try:
        models = await opencode.list_models()
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    return {
        "models": [
            {
                "id": f"{item.get('providerID')}/{item.get('modelID') or item.get('id')}",
                "name": item.get("name") or item.get("modelID") or item.get("id"),
                "providerID": item.get("providerID"),
                "modelID": item.get("modelID") or item.get("id"),
                "status": item.get("status"),
                "contextWindow": _context_window(item),
                "variants": [
                    variant.get("id")
                    for variant in (item.get("variants") or [])
                    if isinstance(variant, dict) and variant.get("id")
                ],
            }
            for item in models
            if item.get("providerID") and (item.get("modelID") or item.get("id"))
        ]
    }


@router.get("/commands")
async def list_commands() -> dict:
    """List registered slash commands."""
    try:
        commands = await opencode.list_commands()
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    return {
        "commands": [
            {"name": item.get("name"), "description": item.get("description")}
            for item in commands
            if item.get("name")
        ]
    }


@router.get("/skills")
async def list_skills() -> dict:
    """List registered skills."""
    try:
        skills = await opencode.list_skills()
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    return {
        "skills": [
            {
                "id": item.get("id"),
                "name": item.get("name"),
                "description": item.get("description"),
            }
            for item in skills
            if item.get("id")
        ]
    }


@router.post("/threads", response_model=Thread, status_code=status.HTTP_201_CREATED)
async def create_thread(body: OpenCodeThreadCreate, conn: Conn) -> Thread:
    """Create a remote OpenCode session and map it to a local thread."""
    try:
        return await opencode_threads_service.create_opencode_thread(
            conn,
            title=body.title,
            agent=body.agent,
            workspace=body.workspace,
            folder_id=body.folder_id,
        )
    except (WorkspaceNotAllowedError, AgentNotAllowedError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc


@router.post("/permissions/{thread_id}", status_code=status.HTTP_204_NO_CONTENT)
async def reply_permission(
    thread_id: int, body: PermissionReplyRequest, conn: Conn
) -> None:
    """Answer a pending permission request for an OpenCode-backed thread."""
    try:
        mapping = opencode_threads_service.validate_chat(conn, thread_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    try:
        await opencode.reply_permission(
            str(mapping["session_id"]), body.request_id, body.decision
        )
    except opencode.PermissionGoneError:
        # The remote request expired (OpenCode restarted). Clearing the
        # local row prevents a permanent dead-end card.
        opencode_state.resolve_permission(
            conn, thread_id, body.request_id, body.decision
        )
        return
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    opencode_state.resolve_permission(conn, thread_id, body.request_id, body.decision)


@router.post("/forms/{thread_id}", status_code=status.HTTP_204_NO_CONTENT)
async def reply_form(thread_id: int, body: FormReplyRequest, conn: Conn) -> None:
    """Answer a pending question form for an OpenCode-backed thread."""
    try:
        mapping = opencode_threads_service.validate_chat(conn, thread_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    try:
        await opencode.reply_form(
            str(mapping["session_id"]), body.form_id, body.answer
        )
    except opencode.FormGoneError:
        # The remote form expired (answered elsewhere or OpenCode restarted).
        # Clearing the local row prevents a permanent dead-end card.
        opencode_state.resolve_form(
            conn, thread_id, body.form_id, status="cancelled"
        )
        return
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    opencode_state.resolve_form(conn, thread_id, body.form_id, body.answer)


@router.post("/forms/{thread_id}/cancel", status_code=status.HTTP_204_NO_CONTENT)
async def cancel_form(thread_id: int, body: FormCancelRequest, conn: Conn) -> None:
    """Dismiss a pending question form for an OpenCode-backed thread."""
    try:
        mapping = opencode_threads_service.validate_chat(conn, thread_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    try:
        await opencode.cancel_form(str(mapping["session_id"]), body.form_id)
    except opencode.FormGoneError:
        opencode_state.resolve_form(
            conn, thread_id, body.form_id, status="cancelled"
        )
        return
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    opencode_state.resolve_form(conn, thread_id, body.form_id, status="cancelled")


async def _start(
    request: Request,
    conn: sqlite3.Connection,
    thread_id: int,
    make: Callable[[sqlite3.Connection, str], AsyncIterator[dict]],
    terminal_events: dict[str, str] = run_manager.TERMINAL_EVENTS,
) -> StreamingResponse:
    """Run ``make(conn, run_id)`` in the background and stream it."""
    path = request.app.state.settings.database_path
    run = await start_run(
        thread_id=thread_id,
        thread_title=threads_service.get_thread(conn, thread_id).title,
        engine="opencode",
        factory=lambda run_id: run_manager.with_connection(
            path, lambda own: make(own, run_id)
        ),
        terminal_events=terminal_events,
    )
    return run_response(run)


@router.post("/chat")
async def chat(
    body: OpenCodeChatRequest, request: Request, conn: Conn
) -> StreamingResponse:
    """Stream one OpenCode turn as the app's SSE event vocabulary."""
    try:
        opencode_chat.validate_run(conn, body.thread_id, body.text)
    except EmptyMessageError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    # Fail fast when the local server is down, before opening the SSE stream.
    try:
        await opencode.info()
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc

    return await _start(
        request,
        conn,
        body.thread_id,
        lambda own, run_id: opencode_chat.stream_run(
            own, body.thread_id, body.text, run_id=run_id
        ),
    )


@router.post("/chat/{thread_id}/compact")
async def compact_session(
    thread_id: int, request: Request, conn: Conn
) -> StreamingResponse:
    """Compact an OpenCode session and stream the summary progress."""
    try:
        opencode_chat.validate_chat(conn, thread_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    # Fail fast when the local server is down, before opening the SSE stream.
    try:
        await opencode.info()
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc

    return await _start(
        request,
        conn,
        thread_id,
        lambda own, run_id: opencode_chat.compact_run(own, thread_id, run_id=run_id),
        terminal_events=run_manager.COMPACTION_TERMINAL_EVENTS,
    )


@router.post("/chat/{thread_id}/continue")
async def continue_reply(
    thread_id: int, body: OpenCodeContinueRequest, request: Request, conn: Conn
) -> StreamingResponse:
    """Continue a stopped OpenCode reply with a follow-up turn."""
    try:
        opencode_chat.validate_continue_target(conn, thread_id, body.message_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except RevertTargetError as exc:
        # A live run is what makes its own target look uncontinuable.
        reject_if_busy(thread_id)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    # Fail fast when the local server is down, before opening the SSE stream.
    try:
        await opencode.info()
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc

    return await _start(
        request,
        conn,
        thread_id,
        lambda own, run_id: opencode_chat.continue_run(
            own, thread_id, body.message_id, run_id=run_id
        ),
    )


@router.post("/chat/{thread_id}/redo")
async def redo_reply(
    thread_id: int, body: OpenCodeRedoRequest, request: Request, conn: Conn
) -> StreamingResponse:
    """Redo an OpenCode reply: revert remotely, then replay the user text."""
    try:
        opencode_chat.validate_chat(conn, thread_id)
        opencode_chat.validate_redo_target(conn, thread_id, body.message_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except RevertTargetError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    return await _start(
        request,
        conn,
        thread_id,
        lambda own, run_id: opencode_chat.regenerate(
            own, thread_id, body.message_id, run_id=run_id
        ),
    )


@router.post("/chat/{thread_id}/edit")
async def edit_message(
    thread_id: int, body: OpenCodeEditRequest, request: Request, conn: Conn
) -> StreamingResponse:
    """Edit an OpenCode user message: revert remotely, then regenerate."""
    try:
        opencode_chat.validate_run(conn, thread_id, body.text)
        opencode_chat.validate_edit_target(conn, thread_id, body.message_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except EmptyMessageError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except RevertTargetError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    return await _start(
        request,
        conn,
        thread_id,
        lambda own, run_id: opencode_chat.edit_and_regenerate(
            own, thread_id, body.message_id, body.text, run_id=run_id
        ),
    )


@router.post(
    "/threads/{thread_id}/fork", response_model=Thread, status_code=status.HTTP_201_CREATED
)
async def fork_thread(thread_id: int, body: OpenCodeForkRequest, conn: Conn) -> Thread:
    """Fork an OpenCode thread at a local message id."""
    try:
        return await opencode_chat.fork(conn, thread_id, body.message_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except RevertTargetError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc


@router.post("/threads/{thread_id}/agent", status_code=status.HTTP_204_NO_CONTENT)
async def switch_agent(thread_id: int, body: OpenCodeAgentRequest, conn: Conn) -> None:
    """Switch the active agent for an OpenCode session."""
    try:
        mapping = opencode_threads_service.validate_chat(conn, thread_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    try:
        agent = opencode_threads_service._resolve_agent(body.agent)
    except AgentNotAllowedError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    try:
        await opencode.set_agent(str(mapping["session_id"]), agent)
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    conn.execute(
        "UPDATE opencode_threads SET agent = ? WHERE thread_id = ?", (agent, thread_id)
    )
    conn.commit()


@router.get("/threads/{thread_id}/session")
async def get_session(thread_id: int, conn: Conn) -> dict:
    """Return the local mapping plus the live remote agent/model."""
    try:
        mapping = opencode_threads_service.validate_chat(conn, thread_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    model = mapping["model"]
    if not model:
        # V2 sessions don't echo the agent's model, so read it from the agent.
        try:
            agents = await opencode.list_agents()
            match = next(
                (item for item in agents if item.get("id") == mapping["agent"]), None
            )
            if match:
                model = opencode_threads_service._model_ref(match.get("model")) or model
        except opencode.OpenCodeError:
            pass
    try:
        info = await opencode.session_info(str(mapping["session_id"]))
        model = opencode_threads_service._model_ref(info.get("model")) or model
    except opencode.OpenCodeError:
        # The local mapping is still useful when the server is unreachable.
        pass
    return {
        "thread_id": thread_id,
        "agent": mapping["agent"],
        "workspace": mapping["workspace"],
        "model": model,
    }


@router.post("/threads/{thread_id}/model", status_code=status.HTTP_204_NO_CONTENT)
async def switch_model(thread_id: int, body: OpenCodeModelRequest, conn: Conn) -> None:
    """Switch the active model for an OpenCode session."""
    try:
        mapping = opencode_threads_service.validate_chat(conn, thread_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    try:
        ref = _model_ref(body.model)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    try:
        await opencode.set_model(str(mapping["session_id"]), ref)
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    conn.execute(
        "UPDATE opencode_threads SET model = ? WHERE thread_id = ?",
        (body.model, thread_id),
    )
    conn.commit()


@router.post("/chat/{thread_id}/command")
async def run_command(
    thread_id: int, body: OpenCodeCommandRequest, request: Request, conn: Conn
) -> StreamingResponse:
    """Run a slash command and stream its events."""
    try:
        opencode_chat.validate_chat(conn, thread_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="name is required")
    display = f"/{name} {body.text}".strip()

    return await _start(
        request,
        conn,
        thread_id,
        lambda own, run_id: opencode_chat.stream_run(
            own,
            thread_id,
            display,
            command=name,
            command_text=body.text,
            run_id=run_id,
        ),
    )


@router.post("/chat/{thread_id}/skill")
async def run_skill(
    thread_id: int, body: OpenCodeSkillRequest, request: Request, conn: Conn
) -> StreamingResponse:
    """Activate a skill and stream its events."""
    try:
        opencode_chat.validate_chat(conn, thread_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    skill_id = body.skill_id.strip()
    if not skill_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="skill_id is required"
        )
    display = (
        f"/{skill_id} {body.text}".strip()
        if body.text.strip()
        else f"Skill: {skill_id}"
    )

    return await _start(
        request,
        conn,
        thread_id,
        lambda own, run_id: opencode_chat.stream_run(
            own,
            thread_id,
            display,
            skill_id=skill_id,
            skill_text=body.text,
            run_id=run_id,
        ),
    )


@router.post("/chat/{thread_id}/delete", status_code=status.HTTP_204_NO_CONTENT)
async def delete_message(
    thread_id: int, body: OpenCodeDeleteRequest, conn: Conn
) -> None:
    """Delete an OpenCode message and everything after it, remotely and locally."""
    try:
        opencode_chat.validate_delete_target(conn, thread_id, body.message_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except RevertTargetError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    await run_manager.manager.abort_for_thread(thread_id)
    try:
        await opencode_chat.delete_from(conn, thread_id, body.message_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except RevertTargetError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
