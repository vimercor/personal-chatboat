#!/usr/bin/env python3
"""Import an existing OpenCode session into the chatbot database.

Usage:
    uv run python scripts/import_opencode_session.py --session ses_... [--fork]
        [--title "..."]

With ``--fork`` a copy of the session is created on the OpenCode server and
imported, leaving the original untouched. Prints the new thread descriptor as
JSON. Re-importing the same remote session exits with status 2.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sqlite3
import sys
from pathlib import Path

# Make ``app`` importable when run as a script from the backend directory.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import Settings  # noqa: E402
from app.db import ensure_initialized, set_db_path  # noqa: E402
from app.services.session_import import (  # noqa: E402
    SessionAlreadyImportedError,
    import_session,
)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--session", required=True, help="OpenCode session id")
    parser.add_argument("--fork", action="store_true", help="fork before importing")
    parser.add_argument("--title", default=None, help="local thread title")
    args = parser.parse_args()

    settings = Settings.from_env()
    set_db_path(settings.database_path)
    ensure_initialized(settings.database_path)

    conn = sqlite3.connect(settings.database_path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    try:
        result = asyncio.run(
            import_session(conn, args.session, fork=args.fork, title=args.title)
        )
    except SessionAlreadyImportedError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    finally:
        conn.close()

    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
