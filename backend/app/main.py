"""Minimal FastAPI application: health route and app-wide settings."""

import sqlite3
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.api.agents import router as agents_router
from app.api.chat import router as chat_router
from app.api.enhance import router as enhance_router
from app.api.folders import router as folders_router
from app.api.opencode import router as opencode_router
from app.api.projects import router as projects_router
from app.api.settings import router as settings_router
from app.api.threads import router as threads_router
from app.config import Settings
from app.db import ensure_initialized, set_db_path
from app.services import app_settings
from app.services.chat import mark_stale_streaming_interrupted


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        ensure_initialized(settings.database_path)
        set_db_path(settings.database_path)
        conn = sqlite3.connect(settings.database_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            mark_stale_streaming_interrupted(conn)
            app_settings.load_allowed_roots(conn)
        finally:
            conn.close()
        yield

    app = FastAPI(title="Personal Chatbot", lifespan=lifespan)
    app.state.settings = settings

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    app.include_router(agents_router)
    app.include_router(threads_router)
    app.include_router(projects_router)
    app.include_router(folders_router)
    app.include_router(settings_router)
    app.include_router(enhance_router)
    app.include_router(chat_router)
    app.include_router(opencode_router)
    from app.api.models import router as models_router

    app.include_router(models_router)

    return app


app = create_app()
