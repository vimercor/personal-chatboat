#!/usr/bin/env python3
"""Phase 0 spike: prove the OpenCode local API contract end-to-end.

Creates a throwaway session in a sandbox directory, subscribes to the global
SSE event stream, sends one prompt, prints the mapped events, then deletes the
session. Read-only against the user's projects: no files are touched.

Usage:
    uv run python scripts/opencode_spike.py [--agent plan] [--prompt "..."]
"""

from __future__ import annotations

import argparse
import base64
import json
import sys
import threading
import urllib.parse
import urllib.request
from pathlib import Path

SERVICE_FILES = [
    Path.home() / ".local/state/opencode/service.json",
    Path.home() / ".config/opencode/service.json",
]

# The API takes repeated ``types=`` params; a comma list is rejected with 400.
EVENT_TYPES = [
    "session.execution.started",
    "session.execution.succeeded",
    "session.execution.failed",
    "session.execution.interrupted",
    "session.text.started",
    "session.text.delta",
    "session.text.ended",
    "session.tool.called",
    "session.tool.success",
    "session.tool.failed",
    "permission.asked",
    "permission.replied",
    "session.idle",
]


def load_service() -> dict:
    """Read the running service registration; fall back to the config copy."""
    for path in SERVICE_FILES:
        if not path.exists():
            continue
        data = json.loads(path.read_text())
        if "url" in data and "password" in data:
            return data
    raise SystemExit("No OpenCode service registration found. Run `opencode service status`.")


def auth_header(password: str) -> str:
    token = base64.b64encode(f"opencode:{password}".encode()).decode()
    return f"Basic {token}"


def request_json(base: str, password: str, method: str, path: str, body: dict | None = None):
    url = base + path
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", auth_header(password))
    req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read()
    return json.loads(raw) if raw else None


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--agent", default="plan")
    parser.add_argument("--model", default=None, help="provider/model")
    parser.add_argument("--workspace", default="/tmp/opencode/chat-sandbox")
    parser.add_argument("--prompt", default="Reply with exactly: hello from opencode")
    parser.add_argument("--timeout", type=float, default=90.0)
    parser.add_argument("--keep-session", action="store_true")
    args = parser.parse_args()

    service = load_service()
    base = service["url"].rstrip("/")
    password = service["password"]
    print(f"service: {base}  (pid {service.get('pid')})")

    info = request_json(base, password, "GET", "/api/info")
    print(f"info: version={info.get('version')} capabilities={info.get('capabilities')}")

    workspace = Path(args.workspace)
    workspace.mkdir(parents=True, exist_ok=True)

    create_body: dict = {
        "title": "spike: chat-app integration probe",
        "agent": args.agent,
        "location": {"directory": str(workspace)},
        "permissions": [],
    }
    if args.model:
        provider, _, model_id = args.model.partition("/")
        create_body["model"] = {"providerID": provider, "id": model_id}

    created = request_json(base, password, "POST", "/api/session", create_body)
    session = created["data"]
    session_id = session["id"]
    print(f"session: {session_id} agent={session.get('agent')} model={session.get('model')}")

    events: list[dict] = []
    ready = threading.Event()
    done = threading.Event()
    errors: list[str] = []

    def listen() -> None:
        query = "&".join(f"types={urllib.parse.quote(t)}" for t in EVENT_TYPES)
        url = f"{base}/api/event?{query}"
        req = urllib.request.Request(url)
        req.add_header("Authorization", auth_header(password))
        req.add_header("Accept", "text/event-stream")
        try:
            with urllib.request.urlopen(req, timeout=args.timeout) as resp:
                for raw in resp:
                    line = raw.decode("utf-8", "replace").rstrip("\n")
                    if not line or line.startswith(":"):
                        continue
                    if not line.startswith("data:"):
                        continue
                    payload = line[5:].strip()
                    try:
                        event = json.loads(payload)
                    except json.JSONDecodeError:
                        continue
                    etype = event.get("type", "")
                    if etype == "server.connected":
                        ready.set()
                        continue
                    data = event.get("data") or {}
                    if data.get("sessionID") != session_id:
                        continue
                    events.append(event)
                    if etype in {
                        "session.idle",
                        "session.execution.succeeded",
                        "session.execution.failed",
                        "session.execution.interrupted",
                    }:
                        done.set()
                        return
        except Exception as exc:  # noqa: BLE001 - spike reports raw failure
            errors.append(f"{type(exc).__name__}: {exc}")
            ready.set()
            done.set()

    listener = threading.Thread(target=listen, daemon=True)
    listener.start()
    if not ready.wait(10):
        print("warning: no server.connected event within 10s; prompting anyway")

    print(f"prompt: {args.prompt!r}")
    request_json(base, password, "POST", f"/api/session/{session_id}/prompt", {"text": args.prompt})

    done.wait(args.timeout)
    listener.join(timeout=2)

    print(f"\n--- events ({len(events)}) ---")
    text = ""
    for event in events:
        etype = event.get("type")
        data = event.get("data") or {}
        if etype == "session.text.delta":
            text += data.get("delta", "")
            print(f"{etype}: {data.get('delta')!r}")
        elif etype == "session.text.ended":
            text = data.get("text", text)
            print(f"{etype}: {len(text)} chars")
        elif etype == "session.tool.called":
            print(f"{etype}: id={data.get('id')} executed={data.get('executed')}")
        elif etype == "permission.asked":
            print(f"{etype}: action={data.get('action')} resources={data.get('resources')}")
        else:
            print(f"{etype}: {json.dumps(data)[:200]}")

    print("\n--- final text ---")
    print(text or "(no text)")
    if errors:
        print("\n--- listener errors ---")
        for err in errors:
            print(err)

    if not args.keep_session:
        request_json(base, password, "DELETE", f"/api/session/{session_id}")
        print(f"\ndeleted session {session_id}")
    else:
        print(f"\nkept session {session_id}")

    return 0 if text else 1


if __name__ == "__main__":
    sys.exit(main())
