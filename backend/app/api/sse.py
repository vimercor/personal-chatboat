"""Server-sent-event formatting shared by the chat routes."""

import json


def sse_event(event: dict, *, event_id: int | None = None) -> str:
    """Format one event as ``event: <TYPE>\\ndata: <json>\\n\\n``.

    ``event_id`` adds a leading ``id:`` line, which clients use to resume.
    """
    payload = {
        key: value for key, value in event.items() if key not in ("type", "seq")
    }
    prefix = "" if event_id is None else f"id: {event_id}\n"
    return f"{prefix}event: {event['type']}\ndata: {json.dumps(payload)}\n\n"
