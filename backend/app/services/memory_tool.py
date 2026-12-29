"""Pure text operations on one memory store file.

A store is Markdown: a header made of the leading ``#`` and blank lines, then
entries separated by a line that holds only ``§``. Nothing here touches the
database or the filesystem; callers supply the text and its character budget,
and every length below counts characters, never bytes.
"""

from __future__ import annotations

import re

SEPARATOR = "\n§\n"
MAX_ENTRY_CHARS = 500
ACTIONS = ("add", "patch", "remove")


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
