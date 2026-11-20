"""Server-sent-event formatting shared by the chat routes."""

import json


def sse_event(event: dict) -> str:
    """Format one event as ``event: <TYPE>\\ndata: <json>\\n\\n``."""
    payload = {key: value for key, value in event.items() if key != "type"}
    return f"event: {event['type']}\ndata: {json.dumps(payload)}\n\n"
