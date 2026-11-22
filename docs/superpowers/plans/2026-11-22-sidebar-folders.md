# Sidebar Folders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a project's sessions be filed into flat, named folders shown in the sidebar, without changing where any session runs.

**Architecture:** A new `folders` table keyed by `project_id`, plus a nullable `threads.folder_id` (`ON DELETE SET NULL`). A folder service owns validation and the move operation; two small routers expose CRUD and the thread-move call. The rail expands projects to folder rows, Home groups by folder, and `SessionRow` gains a move menu.

**Tech Stack:** Python 3.14 / FastAPI / sqlite3 / pytest; React 19 / TypeScript / Vite / Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-11-22-sidebar-folders-and-themes-design.md`

## Global Constraints

- Nested folders are out of scope: `parent_id` is stored but any non-null value is rejected with HTTP 400.
- A folder never changes a session's workspace, agent, model, project, or remote OpenCode session. Moving writes only `threads.folder_id`.
- Deleting a folder sets member `threads.folder_id` to NULL. It never deletes threads or calls OpenCode.
- Deleting a project cascades its folders; threads survive with `project_id` and `folder_id` NULL (existing behaviour for `project_id`).
- Folder names are trimmed, non-empty, and unique per project case-insensitively.
- Only `POST /api/opencode/threads` accepts `folder_id`; a folder whose project differs from the derived workspace project is ignored (session created unfiled), never a 400.
- Local (non-OpenCode) chats cannot be filed.
- No drag-and-drop in v1.
- Backend commands run from `backend/`; frontend commands from `frontend/`.

## Review Focus

- Moving a thread into a folder belonging to another project must be rejected, never silently reassigned.
- Deleting a folder must leave its sessions alive and visible under "Unfiled" with `folder_id = NULL`.
- Deleting a project must leave its sessions alive with both `project_id` and `folder_id` cleared.
- Creating a session with a folder that does not match the resolved workspace must create it unfiled, not fail and not mis-file it.
- Two folders in one project whose names differ only by case must not coexist.

---

### Task 1: Schema, migration, and uniqueness

**Files:**
- Modify: `backend/app/db.py` (`SCHEMA`, `_migrate`)
- Test: `backend/tests/test_folders.py` (new)

**Interfaces:**
- Produces: `folders(id, project_id, name, parent_id, position, created_at)`; `threads.folder_id`; indexes `idx_folders_name` (unique, case-insensitive per project), `idx_folders_project`, `idx_threads_folder`.

- [ ] **Step 1: Write the failing tests**

```python
# backend/tests/test_folders.py
import sqlite3
from pathlib import Path

import pytest

from app.db import init_db


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "folders.sqlite3"
    init_db(path)
    return path


@pytest.fixture
def conn(db_path: Path):
    connection = sqlite3.connect(db_path, check_same_thread=False)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys=ON")
    try:
        yield connection
    finally:
        connection.close()


def _project(conn: sqlite3.Connection) -> int:
    cursor = conn.execute(
        "INSERT INTO projects (name, path, created_at, last_opened_at)"
        " VALUES ('p', '/tmp/p', 'now', 'now')"
    )
    conn.commit()
    return int(cursor.lastrowid)


def test_schema_has_folders_and_thread_folder_column(conn: sqlite3.Connection) -> None:
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    columns = {row[1] for row in conn.execute("PRAGMA table_info(threads)")}
    assert "folders" in tables
    assert "folder_id" in columns


def test_folder_names_are_unique_per_project_case_insensitively(
    conn: sqlite3.Connection,
) -> None:
    project_id = _project(conn)
    conn.execute(
        "INSERT INTO folders (project_id, name, position, created_at) VALUES (?, 'Work', 0, 'now')",
        (project_id,),
    )
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(
            "INSERT INTO folders (project_id, name, position, created_at) VALUES (?, 'work', 1, 'now')",
            (project_id,),
        )


def test_init_db_is_idempotent(db_path: Path) -> None:
    init_db(db_path)
    init_db(db_path)
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_folders.py -v`
Expected: FAIL — `folders` table missing.

- [ ] **Step 3: Add the schema and migration**

In `backend/app/db.py`, add to `SCHEMA` after the `projects` table:

```sql
CREATE TABLE IF NOT EXISTS folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    parent_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
```

Add `folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL` to the `threads` definition for fresh databases, and these indexes at the end:

```sql
CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_name
    ON folders(project_id, name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_folders_project ON folders(project_id);
CREATE INDEX IF NOT EXISTS idx_threads_folder ON threads(folder_id);
```

In `_migrate()`, after the `project_id` check:

```python
if "folder_id" not in thread_columns:
    conn.execute(
        "ALTER TABLE threads ADD COLUMN folder_id INTEGER"
        " REFERENCES folders(id) ON DELETE SET NULL"
    )
```

Keep the `CREATE INDEX IF NOT EXISTS idx_threads_folder` in `_migrate` too, after the column exists (mirror the existing `idx_threads_project` pattern).

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_folders.py -v`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add backend/app/db.py backend/tests/test_folders.py
git commit -m "feat: add folders table and threads.folder_id"
```

---

### Task 2: Folder model and service CRUD

**Files:**
- Modify: `backend/app/models.py`
- Create: `backend/app/services/folders.py`
- Test: `backend/tests/test_folders.py`

**Interfaces:**
- Consumes: `folders` + `threads.folder_id` from Task 1.
- Produces:
  - `class Folder(BaseModel): id: int; project_id: int; name: str; parent_id: int | None = None; position: int; created_at: str; session_count: int = 0`
  - `FolderNotFoundError`, `FolderNameConflictError`, `FolderValidationError`
  - `list_folders(conn, project_id: int) -> list[Folder]`
  - `get_folder(conn, folder_id: int) -> Folder`
  - `create_folder(conn, project_id: int, name: str, *, parent_id: int | None = None) -> Folder`
  - `update_folder(conn, folder_id: int, *, name: str | None = None, position: int | None = None) -> Folder`
  - `delete_folder(conn, folder_id: int) -> None`

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_folders.py`:

```python
from app.services import folders as folders_service
from app.services.folders import (
    FolderNameConflictError,
    FolderNotFoundError,
    FolderValidationError,
)


def test_create_list_and_order_folders(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    b = folders_service.create_folder(conn, project_id, "Beta")
    a = folders_service.create_folder(conn, project_id, "Alpha")
    assert [f.name for f in folders_service.list_folders(conn, project_id)] == ["Beta", "Alpha"]
    assert b.position == 0 and a.position == 1


def test_folder_name_is_trimmed_and_blank_rejected(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    created = folders_service.create_folder(conn, project_id, "  Inbox  ")
    assert created.name == "Inbox"
    with pytest.raises(FolderValidationError):
        folders_service.create_folder(conn, project_id, "   ")


def test_duplicate_name_is_case_insensitive(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    folders_service.create_folder(conn, project_id, "Work")
    with pytest.raises(FolderNameConflictError):
        folders_service.create_folder(conn, project_id, "work")


def test_parent_id_is_reserved_and_rejected(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    with pytest.raises(FolderValidationError):
        folders_service.create_folder(conn, project_id, "Child", parent_id=1)


def test_unknown_project_rejected(conn: sqlite3.Connection) -> None:
    with pytest.raises(FolderValidationError):
        folders_service.create_folder(conn, 999, "Work")


def test_project_delete_cascades_folders_and_clears_thread_folder(
    conn: sqlite3.Connection,
) -> None:
    project_id = _project(conn)
    folder = folders_service.create_folder(conn, project_id, "Work")
    agent_id = conn.execute(
        "INSERT INTO agents (name, system_prompt, model, created_at, updated_at)"
        " VALUES ('a', '', 'm', 'now', 'now')"
    ).lastrowid
    thread_id = conn.execute(
        "INSERT INTO threads (agent_id, title, project_id, folder_id, created_at)"
        " VALUES (?, 't', ?, ?, 'now')",
        (agent_id, project_id, folder.id),
    ).lastrowid
    conn.commit()

    conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
    conn.commit()

    row = conn.execute(
        "SELECT project_id, folder_id FROM threads WHERE id = ?", (thread_id,)
    ).fetchone()
    assert row["project_id"] is None and row["folder_id"] is None
    assert conn.execute("SELECT COUNT(*) FROM folders").fetchone()[0] == 0


def test_rename_and_delete_unfile_sessions(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    folder = folders_service.create_folder(conn, project_id, "Work")
    agent_id = conn.execute(
        "INSERT INTO agents (name, system_prompt, model, created_at, updated_at)"
        " VALUES ('a', '', 'm', 'now', 'now')"
    ).lastrowid
    thread_id = conn.execute(
        "INSERT INTO threads (agent_id, title, project_id, folder_id, created_at)"
        " VALUES (?, 't', ?, ?, 'now')",
        (agent_id, project_id, folder.id),
    ).lastrowid
    conn.commit()

    renamed = folders_service.update_folder(conn, folder.id, name="Renamed")
    assert renamed.name == "Renamed"
    assert folders_service.list_folders(conn, project_id)[0].session_count == 1

    folders_service.delete_folder(conn, folder.id)
    assert conn.execute("SELECT folder_id FROM threads WHERE id = ?", (thread_id,)).fetchone()[0] is None
    with pytest.raises(FolderNotFoundError):
        folders_service.get_folder(conn, folder.id)
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_folders.py -v`
Expected: FAIL — `app.services.folders` does not exist.

- [ ] **Step 3: Implement the model and service**

Add `Folder` to `backend/app/models.py`. In the service:

- `_clean_name`: strip; raise `FolderValidationError("Folder name must not be empty.")` when empty; raise conflict when a same-project row matches `name = ? COLLATE NOCASE` and a different id.
- `create_folder`: verify the project exists; reject non-null `parent_id`; compute `position = COALESCE(MAX(position), -1) + 1`; insert; commit; return `get_folder`.
- `get_folder`: single row with `(SELECT COUNT(*) FROM threads WHERE folder_id = f.id) AS session_count`; raise `FolderNotFoundError`.
- `list_folders`: same select filtered by project, `ORDER BY position, name COLLATE NOCASE`.
- `update_folder`: only mutate provided fields after the same name validation; return `get_folder`.
- `delete_folder`: raise if missing; `UPDATE threads SET folder_id = NULL WHERE folder_id = ?`; delete; commit. Wrap both statements in one transaction.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_folders.py -v`
Expected: PASS (9 tests).

- [ ] **Step 5: Commit**

```bash
git add backend/app/models.py backend/app/services/folders.py backend/tests/test_folders.py
git commit -m "feat: folder CRUD service"
```

---

### Task 3: Thread folder fields and move operation

**Files:**
- Modify: `backend/app/models.py` (`Thread`)
- Modify: `backend/app/services/threads.py` (`_THREAD_SELECT`)
- Modify: `backend/app/services/folders.py`
- Test: `backend/tests/test_folders.py`

**Interfaces:**
- Consumes: `get_thread`, `ThreadNotFoundError` from `app.services.threads`; `get_folder` from Task 2.
- Produces:
  - `Thread.folder_id: int | None = None`, `Thread.folder_name: str | None = None`
  - `move_thread(conn, thread_id: int, folder_id: int | None) -> Thread`

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_folders.py`:

```python
from app.services import threads as threads_service
from app.services.threads import ThreadNotFoundError


def _thread(conn, project_id, folder_id=None) -> int:
    agent_id = conn.execute(
        "INSERT INTO agents (name, system_prompt, model, created_at, updated_at)"
        " VALUES ('a', '', 'm', 'now', 'now')"
    ).lastrowid
    thread_id = conn.execute(
        "INSERT INTO threads (agent_id, title, project_id, folder_id, created_at)"
        " VALUES (?, 't', ?, ?, 'now')",
        (agent_id, project_id, folder_id),
    ).lastrowid
    conn.commit()
    return int(thread_id)


def test_move_thread_between_folders_and_unfile(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    folder = folders_service.create_folder(conn, project_id, "Work")
    thread_id = _thread(conn, project_id)

    moved = folders_service.move_thread(conn, thread_id, folder.id)
    assert moved.folder_id == folder.id
    assert moved.folder_name == "Work"

    unfiled = folders_service.move_thread(conn, thread_id, None)
    assert unfiled.folder_id is None and unfiled.folder_name is None


def test_move_thread_rejects_other_projects_folder(conn: sqlite3.Connection) -> None:
    p1, p2 = _project(conn), _project(conn)
    foreign = folders_service.create_folder(conn, p2, "Other")
    thread_id = _thread(conn, p1)
    with pytest.raises(FolderValidationError):
        folders_service.move_thread(conn, thread_id, foreign.id)


def test_move_thread_rejects_local_chat(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    folder = folders_service.create_folder(conn, project_id, "Work")
    agent_id = conn.execute(
        "INSERT INTO agents (name, system_prompt, model, created_at, updated_at)"
        " VALUES ('a', '', 'm', 'now', 'now')"
    ).lastrowid
    local = conn.execute(
        "INSERT INTO threads (agent_id, title, created_at) VALUES (?, 'local', 'now')",
        (agent_id,),
    ).lastrowid
    conn.commit()
    with pytest.raises(FolderValidationError):
        folders_service.move_thread(conn, int(local), folder.id)


def test_move_thread_unknown_ids(conn: sqlite3.Connection) -> None:
    with pytest.raises(ThreadNotFoundError):
        folders_service.move_thread(conn, 999, None)
    project_id = _project(conn)
    thread_id = _thread(conn, project_id)
    with pytest.raises(FolderNotFoundError):
        folders_service.move_thread(conn, thread_id, 999)
```

Also add one assertion to an existing list test or a new one:

```python
def test_list_threads_includes_folder_name(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    folder = folders_service.create_folder(conn, project_id, "Work")
    _thread(conn, project_id, folder.id)
    listed = threads_service.list_threads(conn)
    assert listed[0].folder_name == "Work"
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_folders.py -v`
Expected: FAIL — `Thread` has no `folder_id` / `move_thread` missing.

- [ ] **Step 3: Implement**

`_THREAD_SELECT` in `threads.py` becomes:

```sql
SELECT t.id, t.agent_id, t.title, t.created_at, t.project_id,
       t.folder_id, p.name AS project_name, f.name AS folder_name,
       CASE WHEN ot.thread_id IS NULL THEN 'openrouter' ELSE 'opencode' END AS engine
FROM threads t
LEFT JOIN opencode_threads ot ON ot.thread_id = t.id
LEFT JOIN projects p ON p.id = t.project_id
LEFT JOIN folders f ON f.id = t.folder_id
```

`move_thread`:

- `get_thread(conn, thread_id)` raises `ThreadNotFoundError` if missing.
- If `folder_id is None`: update to NULL, commit, return the thread.
- Else: the thread must have a `project_id` (`FolderValidationError` otherwise); `get_folder` raises `FolderNotFoundError`; the folder's `project_id` must equal the thread's (`FolderValidationError`); update, commit, return `get_thread`.
- Never touch `opencode_threads` or any remote session.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_folders.py tests/test_threads.py tests/test_thread_lifecycle.py -v`
Expected: PASS; no regression.

- [ ] **Step 5: Commit**

```bash
git add backend/app/models.py backend/app/services/threads.py backend/app/services/folders.py backend/tests/test_folders.py
git commit -m "feat: move threads between folders"
```

---

### Task 4: HTTP API for folders, moving, and creation

**Files:**
- Create: `backend/app/api/folders.py`
- Modify: `backend/app/main.py` (include router)
- Modify: `backend/app/api/threads.py`
- Modify: `backend/app/api/opencode.py`
- Modify: `backend/app/services/opencode_threads.py`
- Modify: `backend/app/models.py`
- Test: `backend/tests/test_folders.py`

**Interfaces:**
- Consumes: Task 2/3 service functions.
- Produces:
  - `FolderCreate(name: str, parent_id: int | None = None)`
  - `FolderUpdate(name: str | None = None, position: int | None = None)`
  - `ThreadFolderUpdate(folder_id: int | None)`
  - `OpenCodeThreadCreate.folder_id: int | None = None`
  - `create_opencode_thread(..., folder_id: int | None = None)`
  - Routes listed below.

- [ ] **Step 1: Write the failing tests**

Append TestClient tests to `backend/tests/test_folders.py`. Reuse the fixtures pattern from `tests/test_projects.py` (a `client` fixture built with `create_app(Settings(database_path=db_path))` and `app.dependency_overrides[get_db]`). Add:

```python
def test_folder_crud_endpoints(client, root) -> None:
    project_id = client.post("/api/projects", json={"path": str(root / "project-a")}).json()["id"]
    created = client.post(f"/api/projects/{project_id}/folders", json={"name": "Work"})
    assert created.status_code == 201
    folder = created.json()
    assert folder["name"] == "Work" and folder["session_count"] == 0

    assert client.post(
        f"/api/projects/{project_id}/folders", json={"name": "work"}
    ).status_code == 409
    assert client.post(
        f"/api/projects/{project_id}/folders", json={"name": "X", "parent_id": 1}
    ).status_code == 400

    renamed = client.patch(f"/api/folders/{folder['id']}", json={"name": "Inbox"})
    assert renamed.status_code == 200 and renamed.json()["name"] == "Inbox"

    assert client.delete(f"/api/folders/{folder['id']}").status_code == 204
    assert client.get(f"/api/projects/{project_id}/folders").json() == []


def test_move_endpoint_and_errors(client, root, conn) -> None:
    project_id = client.post("/api/projects", json={"path": str(root / "project-a")}).json()["id"]
    folder = client.post(f"/api/projects/{project_id}/folders", json={"name": "Work"}).json()
    agent_id = client.post("/api/agents", json={
        "name": "A", "system_prompt": "", "model": "openai/gpt-4o-mini", "temperature": 0.7,
    }).json()["id"]
    thread_id = client.post("/api/threads", json={"agent_id": agent_id}).json()["id"]

    moved = client.put(f"/api/threads/{thread_id}/folder", json={"folder_id": folder["id"]})
    assert moved.status_code == 200 and moved.json()["folder_id"] == folder["id"]
    assert moved.json()["folder_name"] == "Work"

    assert client.put(f"/api/threads/{thread_id}/folder", json={"folder_id": 999}).status_code == 404
```

Test creation with a folder and the mismatch guard by monkeypatching `opencode.create_session` as `test_projects.py` does:

```python
def test_create_session_with_folder(client, root, monkeypatch) -> None:
    project_id = client.post("/api/projects", json={"path": str(root / "project-a")}).json()["id"]
    folder = client.post(f"/api/projects/{project_id}/folders", json={"name": "Work"}).json()

    async def fake_create_session(**kwargs):
        return {"id": "ses_folder"}

    monkeypatch.setattr(opencode, "create_session", fake_create_session)
    created = client.post("/api/opencode/threads", json={
        "agent": "ask-chat",
        "workspace": str(root / "project-a"),
        "folder_id": folder["id"],
    })
    assert created.status_code == 201
    assert created.json()["folder_id"] == folder["id"]

    other = client.post("/api/opencode/threads", json={
        "agent": "ask-chat",
        "workspace": str(root / "project-b"),
        "folder_id": folder["id"],
    })
    assert other.status_code == 201
    assert other.json()["folder_id"] is None
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_folders.py -v`
Expected: FAIL — 404/405 on the new routes.

- [ ] **Step 3: Implement**

`backend/app/api/folders.py`:

- `router = APIRouter(prefix="/api", tags=["folders"])`
- `GET /projects/{project_id}/folders` → `list_folders`
- `POST /projects/{project_id}/folders` → 201, maps `FolderNameConflictError` → 409, `FolderValidationError` → 400
- `PATCH /folders/{folder_id}` → 200, same mappings + 404
- `DELETE /folders/{folder_id}` → 204

`api/threads.py`: `PUT /{thread_id}/folder` with `ThreadFolderUpdate`; maps `ThreadNotFoundError`/`FolderNotFoundError` → 404, `FolderValidationError` → 400.

`api/opencode.py`: pass `folder_id=body.folder_id` into `create_opencode_thread`.

`services/opencode_threads.py`: after `project_id` is ensured and both rows are being inserted, resolve:

```python
resolved_folder: int | None = None
if folder_id is not None:
    try:
        candidate = folders_service.get_folder(conn, folder_id)
    except folders_service.FolderNotFoundError:
        candidate = None
    if candidate is not None and candidate.project_id == project_id:
        resolved_folder = candidate.id
```

Write `resolved_folder` into the `threads` insert (add `folder_id` to the column list). Import `folders as folders_service` lazily inside the function only if needed to avoid a cycle; otherwise import at module top.

`main.py`: `app.include_router(folders.router)` next to the other routers.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_folders.py tests/test_projects.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/api/folders.py backend/app/api/threads.py backend/app/api/opencode.py \
  backend/app/services/opencode_threads.py backend/app/models.py backend/app/main.py \
  backend/tests/test_folders.py
git commit -m "feat: folders API and folder-aware session creation"
```

---

### Task 5: Frontend types and API wrappers

**Files:**
- Modify: `frontend/src/types.ts`
- Modify: `frontend/src/api/threads.ts`
- Modify: `frontend/src/api/opencode.ts`
- Create: `frontend/src/api/folders.ts`
- Test: `frontend/src/api/folders.test.ts` (new)

**Interfaces:**
- Produces:
  - `interface Folder { id: number; project_id: number; name: string; parent_id: number | null; position: number; created_at: string; session_count: number }`
  - `Thread.folder_id?: number | null`, `Thread.folder_name?: string | null`
  - `OpenCodeThreadInput.folder_id?: number`
  - `listFolders(projectId): Promise<Folder[]>`
  - `createFolder(projectId, name): Promise<Folder>`
  - `updateFolder(folderId, input: {name?: string; position?: number}): Promise<Folder>`
  - `deleteFolder(folderId): Promise<void>`
  - `moveThread(threadId, folderId: number | null): Promise<Thread>`

- [ ] **Step 1: Write the failing test**

```ts
// frontend/src/api/folders.test.ts
import { afterEach, expect, it, vi } from 'vitest'
import { createFolder, deleteFolder, listFolders, updateFolder } from './folders'

afterEach(() => vi.unstubAllGlobals())

it('lists, creates, updates, and deletes folders', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ id: 1, name: 'Work' }), { status: 201 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ id: 1, name: 'Inbox' }), { status: 200 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetchMock)

  await listFolders(7)
  await createFolder(7, 'Work')
  await updateFolder(1, { name: 'Inbox' })
  await deleteFolder(1)

  expect(fetchMock.mock.calls[0][0]).toBe('/api/projects/7/folders')
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ name: 'Work' })
  expect(fetchMock.mock.calls[2][0]).toBe('/api/folders/1')
  expect(fetchMock.mock.calls[3][0]).toBe('/api/folders/1')
})
```

Add to the same file:

```ts
it('moves a thread and accepts null to unfile', async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ id: 3, folder_id: null }), { status: 200 }),
  )
  vi.stubGlobal('fetch', fetchMock)
  await moveThread(3, null)
  expect(fetchMock.mock.calls[0][0]).toBe('/api/threads/3/folder')
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ folder_id: null })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/api/folders.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

`api/folders.ts` uses `getJSON`, `postJSON`, `del`, and `request` from `./client`. `moveThread` lives in `api/threads.ts`:

```ts
export function moveThread(threadId: number, folderId: number | null): Promise<Thread> {
  return request<Thread>(`/api/threads/${threadId}/folder`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder_id: folderId }),
  })
}
```

Add `folder_id?: number` to `OpenCodeThreadInput`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- src/api/folders.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/types.ts frontend/src/api/folders.ts frontend/src/api/threads.ts \
  frontend/src/api/opencode.ts frontend/src/api/folders.test.ts
git commit -m "feat: folder API client"
```

---

### Task 6: AppRail folder rows

**Files:**
- Modify: `frontend/src/components/AppRail.tsx`
- Test: `frontend/src/components/AppRail.test.tsx`

**Interfaces:**
- Consumes: `Folder` type from Task 5.
- Produces props additions:
  - `folders: Folder[]`
  - `unfiledCounts: Record<number, number>`
  - `selectedFolderId: number | null`
  - `folderFilter: number | 'unfiled' | null`
  - `onSelectFolder: (projectId: number, folderId: number) => void`
  - `onSelectUnfiled: (projectId: number) => void`
  - `onCreateFolder: (projectId: number, name: string) => void | Promise<void>`
  - `onRenameFolder: (folderId: number, name: string) => void | Promise<void>`
  - `onDeleteFolder: (folder: Folder) => void | Promise<void>`

- [ ] **Step 1: Write the failing tests**

Add to `AppRail.test.tsx` a second project fixture, two folders, and:

```ts
it('test_expands_a_project_to_show_folders_and_counts', async () => {
  const props = setup({ folders: [folderA, folderB] })
  await userEvent.click(
    screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }),
  )
  expect(screen.getByRole('button', { name: /Work/ })).toBeInTheDocument()
  expect(screen.getByText('2')).toBeInTheDocument() // session_count badge
})

it('test_selects_a_folder_and_unfiled', async () => {
  const props = setup({ folders: [folderA] })
  await userEvent.click(screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }))
  await userEvent.click(screen.getByRole('button', { name: /Work/ }))
  expect(props.onSelectFolder).toHaveBeenCalledWith(1, folderA.id)
  await userEvent.click(screen.getByRole('button', { name: /Unfiled/ }))
  expect(props.onSelectUnfiled).toHaveBeenCalledWith(1)
})

it('test_creates_a_folder_inline', async () => {
  const props = setup({ folders: [] })
  await userEvent.click(screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }))
  await userEvent.click(screen.getByRole('button', { name: 'New folder in personal-chatbot' }))
  await userEvent.type(screen.getByLabelText('Folder name'), 'Inbox{Enter}')
  expect(props.onCreateFolder).toHaveBeenCalledWith(1, 'Inbox')
})

it('test_deletes_a_folder_after_confirmation', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  const props = setup({ folders: [folderA] })
  await userEvent.click(screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }))
  await userEvent.click(screen.getByRole('button', { name: `Folder actions for Work` }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
  expect(props.onDeleteFolder).toHaveBeenCalledWith(folderA)
})

it('test_renames_a_folder_inline', async () => {
  const props = setup({ folders: [folderA] })
  await userEvent.click(screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }))
  await userEvent.click(screen.getByRole('button', { name: `Folder actions for Work` }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
  const input = screen.getByLabelText('Rename folder Work')
  await userEvent.clear(input)
  await userEvent.type(input, 'Inbox{Enter}')
  expect(props.onRenameFolder).toHaveBeenCalledWith(folderA.id, 'Inbox')
})
```

Rename reuses the existing inline-input pattern from `SessionRow`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- src/components/AppRail.test.tsx`
Expected: FAIL — unknown props/buttons.

- [ ] **Step 3: Implement**

First extend each component's test `setup()` defaults with the new props (`folders: []`, `unfiledCounts: {}`, `selectedFolderId: null`, `folderFilter: null`, and the new `vi.fn()` handlers) so TypeScript compiles before the assertions run.

- Wrap each project row in a `div`; add a chevron button `aria-label={`Toggle folders for ${project.name}`}` that toggles `expandedProjectId`.
- When expanded, render `folders.filter(f => f.project_id === project.id)` sorted by `position, name`, followed by an "Unfiled · N" row only when the project has unfiled threads (`threads` is not passed to the rail; instead compute unfiled count in `HomeView` and pass `unfiledCounts: Record<number, number>`). Keep the rail's inputs minimal: add `unfiledCounts: Record<number, number>` and render the row only when the count is > 0.
- Folder row: button with folder name and a `span` badge for `session_count`; `⋮` menu with Rename/Delete (mirror `SessionRow`'s `RowMenu`; extract it to `frontend/src/components/RowMenu.tsx` only if duplication grows beyond two uses).
- "New folder in {project.name}" button reveals an input labelled "Folder name"; Enter submits trimmed non-empty text, Escape cancels.
- Selected styling: `folderFilter === folder.id` or `folderFilter === 'unfiled'`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- src/components/AppRail.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/AppRail.tsx frontend/src/components/AppRail.test.tsx
git commit -m "feat: folders in the sidebar rail"
```

---

### Task 7: HomeView folder sections and filtering

**Files:**
- Modify: `frontend/src/components/HomeView.tsx`
- Test: `frontend/src/components/HomeView.test.tsx`

**Interfaces:**
- Consumes: `Folder`, `Thread.folder_id`.
- Produces props additions:
  - `folders: Folder[]`
  - `folderFilter: number | 'unfiled' | null`
  - `onSelectFolder: (folderId: number | null) => void`
  - `onSelectUnfiled: () => void`
  - `onCreateFolder: (projectId: number, name: string) => void | Promise<void>`
  - `onMoveThread: (threadId: number, folderId: number | null) => void | Promise<void>`

- [ ] **Step 1: Write the failing tests**

Add cases to `HomeView.test.tsx`:

```ts
it('test_groups_sessions_by_folder_when_a_project_is_selected', () => {
  setup({
    selectedProjectId: 1,
    folders: [folderWork, folderHome],
    threads: [
      { ...threadA, project_id: 1, folder_id: folderWork.id },
      { ...threadB, project_id: 1, folder_id: null },
    ],
  })
  expect(screen.getByRole('heading', { name: /Work/ })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: /Unfiled/ })).toBeInTheDocument()
  expect(screen.getByText(threadA.title)).toBeInTheDocument()
})

it('test_folder_filter_shows_only_that_folder_and_a_clear_chip', async () => {
  const props = setup({
    selectedProjectId: 1,
    folderFilter: folderWork.id,
    folders: [folderWork],
    threads: [threadA, threadB],
  })
  expect(screen.queryByText(threadB.title)).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Clear folder' }))
  expect(props.onSelectFolder).toHaveBeenCalledWith(null)
})

it('test_search_is_scoped_to_the_selected_folder', async () => {
  setup({
    selectedProjectId: 1,
    folderFilter: folderWork.id,
    folders: [folderWork],
    threads: [{ ...threadA, folder_id: folderWork.id }, { ...threadB, title: 'Work notes', folder_id: null }],
  })
  await userEvent.type(screen.getByRole('searchbox', { name: 'Search sessions' }), 'Work')
  expect(screen.getByText(threadA.title)).toBeInTheDocument()
  expect(screen.queryByText('Work notes')).not.toBeInTheDocument()
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- src/components/HomeView.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

- Scope filter: when `selectedProject` is set, first filter threads by `project_id`; then by folder filter if any; then by search.
- Sections:
  - `folderFilter` is a number → one flat list, newest first, heading = folder name, plus a `Clear folder` chip.
  - `folderFilter === 'unfiled'` → threads with `folder_id == null`.
  - Project selected, filter null → sections in folder order (`folders.filter(f => f.project_id === project.id)`) then "Unfiled"; each section collapsible (`aria-expanded`), local state keyed by folder id; session order newest first (sort by `created_at` desc, then id desc).
  - No project → existing date grouping unchanged.
- Header: when a project is selected, add a `+ New folder` button that calls `onCreateFolder(prompt name)`. Use an inline input rather than `window.prompt` (matches the rail): a small form labelled "New folder name".
- Pass `folders` and `onMoveThread` to each `SessionRow` (Task 8).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- src/components/HomeView.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/HomeView.tsx frontend/src/components/HomeView.test.tsx
git commit -m "feat: folder sections on home"
```

---

### Task 8: SessionRow "Move to folder"

**Files:**
- Modify: `frontend/src/components/SessionRow.tsx`
- Test: `frontend/src/components/SessionRow.test.tsx`

**Interfaces:**
- Consumes: `Folder`.
- Produces props additions:
  - `folders?: Folder[]`
  - `onMove?: (threadId: number, folderId: number | null) => void | Promise<void>`

- [ ] **Step 1: Write the failing tests**

```ts
it('test_move_menu_only_for_project_threads_and_unfiles', async () => {
  const onMove = vi.fn()
  setup({
    thread: { ...thread, project_id: 1, folder_id: 2 },
    folders: [folderWork, folderHome],
    onMove,
  })
  await userEvent.click(screen.getByRole('button', { name: `Session actions for ${thread.title}` }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Move to folder' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Home' }))
  expect(onMove).toHaveBeenCalledWith(thread.id, folderHome.id)

  await userEvent.click(screen.getByRole('button', { name: `Session actions for ${thread.title}` }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Move to folder' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Unfiled' }))
  expect(onMove).toHaveBeenCalledWith(thread.id, null)
})

it('test_no_move_action_without_a_project', () => {
  setup({ thread: { ...thread, project_id: null }, folders: [folderWork], onMove: vi.fn() })
  expect(screen.queryByRole('menuitem', { name: 'Move to folder' })).not.toBeInTheDocument()
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- src/components/SessionRow.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

- Add a third menu item "Move to folder" when `onMove` and `thread.project_id != null` and `folders.length > 0`.
- Clicking it replaces the menu content with a list: every folder in `thread.project_id`, "Unfiled", and "Back". Mark the current `folder_id` with `aria-current="true"`.
- Selecting calls `onMove(thread.id, id)` and closes.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- src/components/SessionRow.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/SessionRow.tsx frontend/src/components/SessionRow.test.tsx
git commit -m "feat: move a session into a folder"
```

---

### Task 9: App wiring

**Files:**
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/components/OpenCodeThreadModal.tsx`
- Test: `frontend/src/App.test.tsx`

**Interfaces:**
- Consumes: Tasks 5–8.
- Produces: app state `folders: Folder[]`, `folderFilter: number | 'unfiled' | null`, `unfiledCounts: Record<number, number>`; handlers `handleSelectFolder`, `handleSelectUnfiled`, `handleCreateFolder`, `handleRenameFolder`, `handleDeleteFolder`, `handleMoveThread`.
- Produces `OpenCodeThreadModalProps.folderId?: number | null` and `folderProjectPath?: string`.

- [ ] **Step 1: Write the failing tests**

Add a module mock next to the existing ones in `App.test.tsx`, and extend the `./api/threads` mock with `moveThread`:

```ts
vi.mock('./api/folders', () => ({
  listFolders: vi.fn().mockResolvedValue([]),
  createFolder: vi.fn(),
  updateFolder: vi.fn(),
  deleteFolder: vi.fn(),
}))
```

Add a folder fixture and a second project-scoped thread, then:

```ts
it('test_selecting_a_project_clears_the_folder_filter', async () => {
  const { listThreads } = await import('./api/threads')
  const { listProjects } = await import('./api/projects')
  const { listFolders } = await import('./api/folders')
  vi.mocked(listProjects).mockResolvedValue([project])
  vi.mocked(listThreads).mockResolvedValue([
    { ...thread, project_id: 1, folder_id: folder.id },
    { ...thread, id: 11, title: 'Other session', project_id: 1, folder_id: null },
  ])
  vi.mocked(listFolders).mockResolvedValue([folder])
  render(<App />)

  await userEvent.click(await screen.findByRole('button', { name: 'personal-chatbot' }))
  await userEvent.click(screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }))
  await userEvent.click(screen.getByRole('button', { name: /Work/ }))
  expect(screen.queryByText('Other session')).toBeNull()

  await userEvent.click(screen.getByRole('button', { name: 'personal-chatbot' }))
  expect(await screen.findByText('Other session')).toBeTruthy()
})

it('test_move_thread_calls_the_api', async () => {
  const { moveThread } = await import('./api/threads')
  const { listFolders } = await import('./api/folders')
  vi.mocked(listFolders).mockResolvedValue([folder])
  render(<App />)
  await userEvent.click(await screen.findByText(thread.title))
  // return home, open the row menu, choose Move to folder -> Work
  await userEvent.click(screen.getByRole('button', { name: 'Home' }))
  await userEvent.click(screen.getByRole('button', { name: `Session actions for ${thread.title}` }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Move to folder' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Work' }))
  await waitFor(() => expect(moveThread).toHaveBeenCalledWith(thread.id, folder.id))
})

it('test_new_session_in_a_folder_passes_folder_id', async () => {
  const { createOpenCodeThread } = await import('./api/opencode')
  vi.mocked(createOpenCodeThread).mockResolvedValue({ ...thread, id: 12 })
  render(<App />)
  await userEvent.click(await screen.findByRole('button', { name: 'personal-chatbot' }))
  await userEvent.click(screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }))
  await userEvent.click(screen.getByRole('button', { name: /Work/ }))
  await userEvent.click(screen.getByRole('button', { name: '+ New session' }))
  await userEvent.click(screen.getByRole('button', { name: 'Create' }))
  await waitFor(() =>
    expect(createOpenCodeThread).toHaveBeenCalledWith(
      expect.objectContaining({ folder_id: folder.id }),
    ),
  )
})

it('test_new_chat_clears_project_and_folder', async () => {
  const { createThread } = await import('./api/threads')
  vi.mocked(createThread).mockResolvedValue({ ...thread, id: 13 })
  render(<App />)
  await userEvent.click(await screen.findByRole('button', { name: 'personal-chatbot' }))
  await userEvent.click(screen.getByRole('button', { name: '+ New chat' }))
  await waitFor(() => expect(createThread).toHaveBeenCalled())
  await userEvent.click(screen.getByRole('button', { name: 'Home' }))
  expect(screen.getByRole('heading', { name: 'Sessions' })).toBeTruthy()
})
```

Adjust the modal submit button name to whatever `OpenCodeThreadModal` uses (it is `Create`) and reuse `project`/`folder` fixtures added at the top of the file.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- src/App.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `refreshFolders`: `GET /api/projects/{id}/folders` for every project via `Promise.all`; flatten into `folders`. Call it alongside `refreshProjects` on mount and after folder mutations.
- `unfiledCounts`: derived with `useMemo` from `threads` (`project_id != null && folder_id == null`), not fetched.
- `handleSelectProject(projectId)`: always `setFolderFilter(null)` then existing behaviour.
- `onHome`: `setSelectedProjectId(null); setFolderFilter(null)`.
- `handleCreateFolder(projectId, name)`: POST, refresh folders; if the project is selected, keep the filter null.
- `handleDeleteFolder(folder)`: DELETE, refresh folders and threads; if it was selected, clear the filter.
- `handleDeleteProject(project)`: after the existing delete, if it was the selected project clear both `selectedProjectId` and `folderFilter`; also drop its folders from local state (the refresh handles it).
- `handleMoveThread`: call `moveThread`, then `refreshThreads`.
- Creation: pass `folderId` to the modal when `folderFilter` is a number and belongs to the selected project. `OpenCodeThreadModal` gains `folderId?: number | null` and `folderProjectPath?: string`; it includes `folder_id` in `onCreate` only while `workspace` (trimmed, no trailing slash) equals `folderProjectPath`. Otherwise it omits it. The modal shows a small "Folder: {name}" chip with an × to drop the folder.
- `+ New chat`: call the existing `handleNewChat` after `setSelectedProjectId(null); setFolderFilter(null)`.

- [ ] **Step 4: Run the full frontend suite and build**

Run: `npm test` and `npm run build`
Expected: all tests pass; TypeScript build clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/App.tsx frontend/src/components/OpenCodeThreadModal.tsx frontend/src/App.test.tsx
git commit -m "feat: wire folders through the app"
```

---

## Final verification

- [ ] `cd backend && uv run pytest -q` — all backend tests pass.
- [ ] `cd backend && uv run ruff check .` — clean.
- [ ] `cd frontend && npm test` — all frontend tests pass.
- [ ] `cd frontend && npm run build` — clean.
- [ ] Manual: create a folder, move a session into it, delete the folder, confirm the session is under Unfiled and still opens with its original workspace.
- [ ] Manual: expand a project in the rail, click a folder, confirm Home filters and the breadcrumb clears.
