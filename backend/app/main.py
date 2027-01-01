"""Minimal FastAPI application: health route and app-wide settings."""

import logging
import sqlite3
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles

from app.api.agents import router as agents_router
from app.api.chat import router as chat_router
from app.api.enhance import router as enhance_router
from app.api.export import router as export_router
from app.api.folders import router as folders_router
from app.api.memory import router as memory_router
from app.api.opencode import router as opencode_router
from app.api.projects import router as projects_router
from app.api.runs import router as runs_router
from app.api.search import router as search_router
from app.api.settings import router as settings_router
from app.api.setup import router as setup_router
from app.api.suggestions import router as suggestions_router
from app.api.threads import router as threads_router
from app.config import Settings
from app.db import ensure_initialized, set_db_path
from app.providers import opencode as opencode_provider
from app.providers import openrouter as openrouter_provider
from app.services import app_settings, opencode_state, run_manager
from app.services.chat import mark_stale_streaming_interrupted, shutdown_sweeps
from app.services.data_dir import _row_counts, adopt_legacy_database, ensure_data_dir
from app.services.session_notes import sweep_notes

log = logging.getLogger(__name__)

SETUP_PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Personal Chatbot setup</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.5 system-ui, sans-serif; margin: 0; min-height: 100vh;
         display: grid; place-items: center; background: #111; color: #eee; }
  main { width: min(460px, calc(100vw - 32px)); padding: 28px; border-radius: 14px;
         background: #1b1b1b; border: 1px solid #333; }
  h1 { font-size: 20px; margin: 0 0 6px; }
  p { color: #bbb; margin: 0 0 20px; }
  label { display: block; font-size: 13px; margin: 14px 0 6px; color: #ccc; }
  input { width: 100%; box-sizing: border-box; padding: 10px; border-radius: 8px;
          border: 1px solid #444; background: #0e0e0e; color: #eee; font: inherit; }
  button { margin-top: 20px; width: 100%; padding: 11px; border: 0; border-radius: 8px;
           background: #e8e8e8; color: #111; font: inherit; font-weight: 600; cursor: pointer; }
  button:disabled { opacity: .6; cursor: wait; }
  #error { margin-top: 14px; color: #ff8a8a; font-size: 14px; min-height: 1.2em; }
  a { color: #9cc7ff; }
</style>
</head>
<body>
<main>
  <h1>Connect OpenRouter</h1>
  <p>The app needs an OpenRouter API key before it can start. Get one at
     <a href="https://openrouter.ai/keys"
        target="_blank" rel="noreferrer">openrouter.ai/keys</a>.</p>
  <form id="setup">
    <label for="token">Setup token (printed by <code>personal-chatbot setup</code>)</label>
    <input id="token" name="token" autocomplete="off" spellcheck="false">
    <label for="key">OpenRouter API key</label>
    <input id="key" name="key" type="password" autocomplete="off" spellcheck="false">
    <button id="submit" type="submit">Save and continue</button>
    <div id="error" role="alert"></div>
  </form>
</main>
<script>
  const params = new URLSearchParams(location.search);
  const token = document.getElementById('token');
  if (params.get('setup')) token.value = params.get('setup');
  const form = document.getElementById('setup');
  const error = document.getElementById('error');
  const submit = document.getElementById('submit');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';
    submit.disabled = true;
    try {
      const response = await fetch('/api/setup/key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: token.value.trim(),
          key: document.getElementById('key').value.trim(),
        }),
      });
      if (response.ok) { location.href = '/'; return; }
      const body = await response.json().catch(() => ({}));
      error.textContent = body.detail || ('HTTP ' + response.status);
    } catch (err) {
      error.textContent = 'Could not reach the backend.';
    } finally {
      submit.disabled = false;
    }
  });
</script>
</body>
</html>
"""


def _has_openrouter_key(settings: Settings) -> bool:
    """Read the effective key without going through a request dependency."""
    try:
        conn = sqlite3.connect(settings.database_path)
        conn.row_factory = sqlite3.Row
        try:
            return bool(
                app_settings.get_openrouter_key(
                    conn, fallback=settings.openrouter_api_key
                )
            )
        finally:
            conn.close()
    except sqlite3.Error:
        return bool(settings.openrouter_api_key)


def _database_is_empty(path: Path) -> bool:
    """True when *path* is a readable database with no threads or messages.

    An unreadable file counts as non-empty, so adoption never overwrites one.
    """
    try:
        return _row_counts(path) == (0, 0)
    except Exception:
        log.warning("database %s is unreadable; refusing to treat it as empty", path)
        return False


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        # Memory bootstrap first, and adoption before ensure_initialized: that
        # call creates the target. Adoption is retried while the target holds
        # no conversation, so a failed first attempt is not permanent. A
        # failure here must not stop the app.
        try:
            ensure_data_dir(settings.app_data_dir)
            if not settings.database_path.exists() or _database_is_empty(
                settings.database_path
            ):
                adopt_legacy_database(settings.database_path, Path("app.sqlite3"))
        except Exception:
            log.exception("memory bootstrap failed")
        ensure_initialized(settings.database_path)
        set_db_path(settings.database_path)
        run_manager.manager.reset()
        conn = sqlite3.connect(settings.database_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            mark_stale_streaming_interrupted(conn)
            opencode_state.mark_stale_subagents_interrupted(conn)
            app_settings.load_allowed_roots(conn)
            # Notes pending from a previous session are written here; a model
            # failure must not stop the app from starting.
            try:
                await sweep_notes(conn)
            except Exception:
                log.exception("session note sweep failed at startup")
        finally:
            conn.close()
        try:
            yield
        finally:
            await run_manager.manager.shutdown()
            await shutdown_sweeps()
            await opencode_provider.close_clients()
            await openrouter_provider.close_clients()

    app = FastAPI(title="Personal Chatbot", lifespan=lifespan)
    app.state.settings = settings

    @app.middleware("http")
    async def html_cache_headers(request, call_next):
        """Never let a browser reuse a stale index.html across upgrades."""
        response = await call_next(request)
        if response.headers.get("content-type", "").startswith("text/html"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    app.include_router(agents_router)
    app.include_router(threads_router)
    app.include_router(projects_router)
    app.include_router(search_router)
    app.include_router(folders_router)
    app.include_router(settings_router)
    app.include_router(enhance_router)
    app.include_router(export_router)
    app.include_router(chat_router)
    app.include_router(runs_router)
    app.include_router(suggestions_router)
    app.include_router(memory_router)
    app.include_router(opencode_router)
    from app.api.models import router as models_router

    app.include_router(models_router)
    app.include_router(setup_router)

    @app.get("/", include_in_schema=False)
    def root():
        """Serve the setup wizard until a key exists, then the built UI."""
        if not _has_openrouter_key(settings):
            return HTMLResponse(SETUP_PAGE)
        index = Path(settings.frontend_dist) / "index.html"
        if index.is_file():
            return FileResponse(index)
        return HTMLResponse(
            "<h1>Personal Chatbot</h1><p>The frontend has not been built.</p>",
            status_code=503,
        )

    # Mount last: API and root routes above win; everything else is static.
    dist = Path(settings.frontend_dist)
    if dist.is_dir():
        app.mount("/", StaticFiles(directory=str(dist), html=True), name="ui")

    return app


app = create_app()
