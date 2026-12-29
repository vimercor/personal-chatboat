"""Memory store text operations and the model-facing ``memory`` tool.

A store is Markdown: a header made of the leading ``#`` and blank lines, then
entries separated by a line that holds only ``§``. ``split_file``,
``join_file`` and ``apply_operations`` are pure: callers supply the text and
its character budget, and every length counts characters, never bytes.
``execute`` is the tool itself: it resolves a thread's agent, seeds and reads
the store, applies a batch, and writes the result through ``agent_memory``.
"""

from __future__ import annotations

import json
import re
import sqlite3
from pathlib import Path

from app.services.agent_memory import (
    get_budgets,
    read_memory_exact,
    seed_memory_file,
    template_budget_line,
    template_title_line,
    write_memory,
)
from app.services.threads import get_thread

SEPARATOR = "\n§\n"
MAX_ENTRY_CHARS = 500
ACTIONS = ("add", "patch", "remove")

# The schema offered to the model. ``PROJECT.md`` is read into the prompt but
# stays out of the writable targets in this phase.
MEMORY_TOOL: dict = {
    "type": "function",
    "function": {
        "name": "memory",
        "description": (
            "Save, change or remove durable facts about the user (target=user) "
            "or about this project and how you work in it (target=memory)."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "target": {"type": "string", "enum": ["user", "memory"]},
                "operations": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "action": {
                                "type": "string",
                                "enum": ["add", "patch", "remove"],
                            },
                            "content": {"type": "string"},
                            "old_text": {"type": "string"},
                        },
                        "required": ["action"],
                    },
                },
            },
            "required": ["target", "operations"],
        },
    },
}

_TARGETS: dict[str, tuple[str, str]] = {
    "user": ("agent", "USER.md"),
    "memory": ("agent", "MEMORY.md"),
}
_BUDGET_INDEX = {"user": 0, "memory": 1}


def _error(message: str) -> str:
    return json.dumps({"success": False, "error": message})


def _public(result: dict) -> dict:
    """Shape ``apply_operations``' result for the model, dropping internals.

    ``entries`` is the parsed store and stays in the process; the model gets
    what it needs to decide the next call: what happened, how full it is, and
    on failure the untouched entries it can patch or remove.
    """
    public = {key: result[key] for key in ("success", "target", "applied", "usage")}
    if "error" in result:
        public["error"] = result["error"]
        public["current_entries"] = result.get("current_entries", [])
    if result.get("duplicate"):
        public["duplicate"] = True
    return public


def _refresh_header(header: str, filename: str) -> str:
    """Replace the template-owned lines in *header* with the template's.

    Only a ``# Budget:`` line and a ``# <filename> — …`` title line are
    rewritten. Headers that carry neither are returned verbatim: a
    hand-written store is not given new prose behind its owner's back. Raises
    ``ValueError`` when the template lacks a line, which ``execute`` turns into
    a tool error.
    """
    title_prefix = f"# {filename} — "
    lines = header.splitlines(keepends=True)
    if not any(line.startswith(("# Budget:", title_prefix)) for line in lines):
        return header
    budget = template_budget_line(filename)
    title = template_title_line(filename)
    refreshed = []
    for line in lines:
        eol = "\n" if line.endswith("\n") else ""
        if line.startswith("# Budget:"):
            refreshed.append(budget + eol)
        elif line.startswith(title_prefix):
            refreshed.append(title + eol)
        else:
            refreshed.append(line)
    return "".join(refreshed)


def _execute(
    conn: sqlite3.Connection, thread_id: int, data_dir: Path, arguments: object
) -> str:
    if not isinstance(arguments, str):
        return _error("arguments must be a JSON object string")
    try:
        parsed = json.loads(arguments)
    except json.JSONDecodeError as exc:
        return _error(f"arguments are not valid JSON: {exc.msg}")
    if not isinstance(parsed, dict):
        return _error("arguments must be a JSON object with target and operations")

    target = parsed.get("target")
    if target == "project":
        return _error(
            "target 'project' is not writable; PROJECT.md is read-only in this phase, "
            "expected user or memory"
        )
    if not isinstance(target, str) or target not in _TARGETS:
        return _error(f"unknown target {target!r}; expected user or memory")
    operations = parsed.get("operations")
    if not isinstance(operations, list):
        return _error("operations must be a list of objects")

    thread = get_thread(conn, thread_id)
    agent = conn.execute(
        "SELECT memory_key, system FROM agents WHERE id = ?", (thread.agent_id,)
    ).fetchone()
    if agent is None:
        return _error(f"Agent {thread.agent_id} does not exist.")
    if agent["system"]:
        return _error("memory is not available for system agents")
    memory_key = agent["memory_key"] or ""
    if not memory_key:
        return _error("this agent has no memory key, so memory is unavailable")

    scope, filename = _TARGETS[target]
    budget = get_budgets(conn)[_BUDGET_INDEX[target]]

    seed_memory_file(scope, data_dir, memory_key, filename)
    try:
        # Strict on the write path: replacing an invalid byte with U+FFFD and
        # writing it back would destroy the original forever.
        text = read_memory_exact(scope, data_dir, memory_key, filename)
    except UnicodeDecodeError:
        return _error(f"{filename} is not valid UTF-8; the file was not modified")

    # Refresh first: the budget must be judged against the header that will be
    # written, or a legacy store is refused when it would fit and written when
    # it would not.
    header, entries = split_file(text)
    try:
        header = _refresh_header(header, filename)
    except (OSError, ValueError) as exc:
        return _error(f"could not read the template's header lines: {exc}")
    result = apply_operations(join_file(header, entries), budget, target, operations)

    if result["success"] and result["applied"]:
        # A duplicate-only batch changes nothing: writing its reported usage
        # back would still add the newline ``join_file`` appends.
        write_memory(
            scope,
            data_dir,
            memory_key,
            filename,
            join_file(header, result["entries"]),
        )
    return json.dumps(_public(result))


def execute(
    conn: sqlite3.Connection, thread_id: int, data_dir: Path, arguments: str
) -> str:
    """Run one ``memory`` tool call and return its JSON result.

    Every failure — unparsable arguments, an unknown thread, a system agent, an
    empty memory key, a full store — comes back as ``{"success": false,
    "error": ...}``. This function never raises, so the run loop can hand the
    result straight back to the model.
    """
    try:
        return _execute(conn, thread_id, Path(data_dir), arguments)
    except Exception as exc:  # noqa: BLE001 - the tool contract is JSON, not raises
        return _error(str(exc))


def split_file(text: str) -> tuple[str, list[str]]:
    """Return ``(header, entries)`` for one store's text.

    The header is the leading run of blank and ``#`` lines, kept verbatim; the
    rest is split on ``§`` separators. Entries keep their inner whitespace and
    are stripped only of the line breaks around the separator.
    """
    lines = text.splitlines(keepends=True)
    index = 0
    while index < len(lines):
        line = lines[index]
        if line.strip() and not line.lstrip().startswith("#"):
            break
        index += 1
    header = "".join(lines[:index])
    body = "".join(lines[index:])
    entries = [part.strip("\r\n") for part in body.split("§")]
    return header, [entry for entry in entries if entry]


def join_file(header: str, entries: list[str]) -> str:
    """Render ``header`` and ``entries`` into the store's text.

    A store with entries ends in one newline, like the shipped templates.
    """
    if not entries:
        return header
    if header and not header.endswith("\n"):
        header += "\n"
    return header + SEPARATOR.join(entries) + "\n"


def _has_control_characters(value: str) -> bool:
    return any((ord(char) < 0x20 and char not in "\n\t") or ord(char) == 0x7F for char in value)


def _validate_entry_text(where: str, name: str, value: object) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return f"{where}: {name} must be a non-empty string"
    if "§" in value:
        return (
            f"{where}: {name} cannot contain § (it separates entries); "
            "store one fact per entry"
        )
    if any(line.lstrip().startswith("#") for line in value.splitlines()):
        return (
            f"{where}: {name} cannot contain a line starting with '#' "
            "(that is the file header); write the fact as plain text"
        )
    if _has_control_characters(value):
        return f"{where}: {name} contains control characters; only newline and tab are allowed"
    if len(value) > MAX_ENTRY_CHARS:
        return (
            f"{where}: {name} is {len(value)} characters; the limit is "
            f"{MAX_ENTRY_CHARS}, shorten it"
        )
    return None


def _validate_old_text(where: str, value: object) -> str | None:
    if not isinstance(value, str) or not value:
        return f"{where}: old_text must be a non-empty string"
    if _has_control_characters(value):
        return f"{where}: old_text contains control characters; only newline and tab are allowed"
    return None


def _occurrences(needle: str, haystack: str) -> list[re.Match[str]]:
    return list(re.finditer(re.escape(needle), haystack, flags=re.IGNORECASE))


def _failure(error: str, target: str, text: str, entries: list[str], budget: int) -> dict:
    return {
        "success": False,
        "target": target,
        "applied": [],
        "usage": f"{len(text)}/{budget}",
        "error": error,
        "current_entries": list(entries),
    }


def apply_operations(text: str, budget: int, target: str, operations: list[dict]) -> dict:
    """Apply a batch of ``add``/``patch``/``remove`` operations all-or-nothing.

    Every operation resolves against a working copy; the character budget is
    checked once on the batch's rendered result, so a batch that removes and
    adds fits even when either half alone would not. On success the result
    carries ``entries``; on failure it carries the untouched ``current_entries``
    and an ``error`` naming what to fix. Nothing is ever truncated.
    """
    header, entries = split_file(text)
    working = list(entries)
    applied: list[str] = []
    duplicates = 0
    changed = False

    def fail(error: str) -> dict:
        return _failure(error, target, text, entries, budget)

    if not isinstance(operations, list):
        return fail("operations must be a list of objects")

    for position, operation in enumerate(operations, start=1):
        where = f"operation {position}"
        if not isinstance(operation, dict):
            return fail(f"{where} must be an object")
        action = operation.get("action")
        if action not in ACTIONS:
            return fail(f"{where}: unknown action {action!r}; expected one of add, patch, remove")

        if action == "add":
            content = operation.get("content")
            problem = _validate_entry_text(where, "content", content)
            if problem is not None:
                return fail(problem)
            assert isinstance(content, str)
            if content in working:
                duplicates += 1
                continue
            working.append(content)
            applied.append(f"add: {content}")
            changed = True
            continue

        old_text = operation.get("old_text")
        problem = _validate_old_text(where, old_text)
        if problem is not None:
            return fail(problem)
        assert isinstance(old_text, str)
        matches = [i for i, entry in enumerate(working) if _occurrences(old_text, entry)]
        if not matches:
            return fail(f"{where}: no entry contains {old_text!r}; current entries: {entries!r}")
        if len(matches) > 1:
            return fail(
                f"{where}: {old_text!r} matches {len(matches)} entries; "
                "use a more specific old_text"
            )
        index = matches[0]

        if action == "remove":
            removed = working.pop(index)
            applied.append(f"remove: {removed}")
            changed = True
            continue

        content = operation.get("content")
        problem = _validate_entry_text(where, "content", content)
        if problem is not None:
            return fail(problem)
        assert isinstance(content, str)
        spans = _occurrences(old_text, working[index])
        if len(spans) > 1:
            return fail(
                f"{where}: {old_text!r} occurs {len(spans)} times in the matched entry; "
                "use a more specific old_text"
            )
        span = spans[0]
        entry = working[index]
        patched = entry[: span.start()] + content + entry[span.end() :]
        if len(patched) > MAX_ENTRY_CHARS:
            return fail(
                f"{where}: the patched entry is {len(patched)} characters; the limit is "
                f"{MAX_ENTRY_CHARS}, shorten it"
            )
        working[index] = patched
        applied.append(f"patch: {patched}")
        changed = True

    # Nothing is written for a no-op batch, so its usage is the file as it is.
    used = len(join_file(header, working)) if changed else len(text)
    if used > budget:
        return fail(
            f"memory is full: {used}/{budget} characters; free at least "
            f"{used - budget} characters by removing or shortening entries"
        )

    result = {
        "success": True,
        "target": target,
        "applied": applied,
        "usage": f"{used}/{budget}",
        "entries": working,
    }
    if operations and duplicates == len(operations):
        result["duplicate"] = True
    return result
