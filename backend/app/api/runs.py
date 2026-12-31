"""HTTP routes for background runs: discovery, replayable events, abort."""

from collections.abc import AsyncIterator, Callable

from fastapi import APIRouter, HTTPException, status
from fastapi.responses import StreamingResponse

from app.api.sse import sse_event
from app.services import run_manager

router = APIRouter(prefix="/api/runs", tags=["runs"])

_BUSY = "A run is already active for this thread."


def run_response(run: run_manager.Run, after: int = 0) -> StreamingResponse:
    """Stream a run's events; closing the response leaves the run going."""

    async def stream() -> AsyncIterator[str]:
        async for event in run_manager.manager.subscribe(run.run_id, after):
            yield sse_event(event, event_id=event["seq"])

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache"},
    )


async def start_run(
    *,
    thread_id: int,
    thread_title: str,
    engine: str,
    factory: Callable[[str], AsyncIterator[dict]],
    terminal_events: dict[str, str] = run_manager.TERMINAL_EVENTS,
) -> run_manager.Run:
    """Start a background run, or answer 409 while the thread has one."""
    try:
        return await run_manager.manager.start(
            thread_id=thread_id,
            thread_title=thread_title,
            engine=engine,
            factory=factory,
            terminal_events=terminal_events,
        )
    except run_manager.RunConflictError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=_BUSY,
        ) from exc


def reject_if_busy(thread_id: int) -> None:
    """Answer 409 while the thread has a run, for routes a live run invalidates."""
    run = run_manager.manager.for_thread(thread_id)
    if run is not None and run["status"] == "running":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=_BUSY)


def _require(run_id: str) -> run_manager.Run:
    run = run_manager.manager.get(run_id)
    if run is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Run not found."
        )
    return run


# Async so the registry is only ever touched from the event loop.
@router.get("")
async def list_runs() -> dict:
    return {"runs": run_manager.manager.list_active()}


@router.get("/thread/{thread_id}")
async def thread_run(thread_id: int) -> dict:
    return {"run": run_manager.manager.for_thread(thread_id)}


@router.get("/{run_id}")
async def get_run(run_id: str) -> dict:
    return run_manager.manager.summary(_require(run_id))


@router.get("/{run_id}/events")
async def run_events(run_id: str, after: int = 0) -> StreamingResponse:
    # Checked here: subscribe() only raises once the response has started.
    return run_response(_require(run_id), after)


@router.post("/{run_id}/abort", status_code=status.HTTP_204_NO_CONTENT)
async def abort_run(run_id: str) -> None:
    _require(run_id)
    await run_manager.manager.abort(run_id)
