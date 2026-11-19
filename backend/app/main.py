"""Minimal FastAPI application: health route and app-wide settings."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.api.agents import router as agents_router
from app.api.enhance import router as enhance_router
from app.api.threads import router as threads_router
from app.config import Settings
from app.db import init_db, set_db_path


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        init_db(settings.database_path)
        set_db_path(settings.database_path)
        yield

    app = FastAPI(title="Personal Chatbot", lifespan=lifespan)
    app.state.settings = settings

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    app.include_router(agents_router)
    app.include_router(threads_router)
    app.include_router(enhance_router)

    return app


app = create_app()
