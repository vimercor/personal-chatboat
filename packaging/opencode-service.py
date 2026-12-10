#!/usr/bin/env python3
"""Supervise `opencode serve` and register its URL/password for the backend.

`opencode serve` prints two lines:

    server listening on http://127.0.0.1:<port>
    server password <password>

It does not reliably write ~/.local/state/opencode/service.json on its own, and
`serve --service` is inconsistent. This wrapper stays in the foreground (so
systemd Type=simple works), writes the registration file the backend reads,
and forwards SIGTERM to the child.
"""

from __future__ import annotations

import json
import os
import pathlib
import re
import signal
import subprocess
import sys
import threading
import time

OPENCODE = os.environ.get(
    "PERSONAL_CHATBOT_OPENCODE_BIN", "/usr/lib/personal-chatbot/bin/opencode"
)
STATE_DIR = pathlib.Path(
    os.environ.get("XDG_STATE_HOME") or (pathlib.Path.home() / ".local/state")
) / "opencode"
SERVICE_FILE = STATE_DIR / "service.json"

LISTEN_RE = re.compile(r"server listening on (https?://\S+)")
PASSWORD_RE = re.compile(r"server password (\S+)")

proc: subprocess.Popen[str] | None = None


def _forward(signum: int, _frame: object) -> None:
    if proc is not None and proc.poll() is None:
        proc.terminate()


def _write_service(url: str, password: str, pid: int) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    data = {"url": url, "password": password, "pid": pid}
    tmp = SERVICE_FILE.with_name(".service.json.tmp")
    tmp.write_text(json.dumps(data) + "\n")
    tmp.chmod(0o600)
    tmp.replace(SERVICE_FILE)


def _clear_service() -> None:
    try:
        SERVICE_FILE.unlink()
    except FileNotFoundError:
        pass


def _start_watchdog() -> threading.Timer:
    def expire() -> None:
        if proc is not None and proc.poll() is None:
            sys.stderr.write("opencode did not register within 60s; stopping\n")
            proc.terminate()

    timer = threading.Timer(60.0, expire)
    timer.daemon = True
    timer.start()
    return timer


def main() -> int:
    global proc

    signal.signal(signal.SIGTERM, _forward)
    signal.signal(signal.SIGINT, _forward)

    proc = subprocess.Popen(
        [OPENCODE, "serve", "--hostname", "127.0.0.1"],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    assert proc.stdout is not None
    watchdog = _start_watchdog()

    url = password = None
    try:
        for line in proc.stdout:
            listen = LISTEN_RE.search(line)
            if listen:
                url = listen.group(1)
            secret = PASSWORD_RE.search(line)
            if secret:
                password = secret.group(1)
                sys.stdout.write("server password [redacted]\n")
            else:
                sys.stdout.write(line)
            sys.stdout.flush()
            if url and password:
                watchdog.cancel()
                _write_service(url, password, proc.pid)
                break

        # Relay the rest of the server output so journald keeps the logs.
        for line in proc.stdout:
            sys.stdout.write(line)
            sys.stdout.flush()
        return proc.wait()
    finally:
        watchdog.cancel()
        _clear_service()
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


if __name__ == "__main__":
    raise SystemExit(main())
