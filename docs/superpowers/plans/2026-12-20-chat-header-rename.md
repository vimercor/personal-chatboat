# Chat Header Rename and Project Path Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the chat header rename the chat title and the project's display label in place, and show the project's real path next to the title.

**Architecture:** One new `PATCH /api/projects/{id}` updates `projects.name` only. A shared `useInlineEdit` hook powers two inline editors: the final breadcrumb (title) and a new project context beside it. App wires both to the existing thread rename and the new project rename, refreshing projects and threads so joined `project_name` values never go stale.

**Tech Stack:** React 19, TypeScript, Vite, Tailwind arbitrary values over CSS variables, Vitest + Testing Library; FastAPI, SQLite, pytest, ruff.

**Spec:** `docs/superpowers/specs/2026-12-20-chat-header-rename-design.md`

## Global Constraints

- All work and commits stay on `feat/chat-header-rename`; never commit to `master`.
- No new dependencies, no raw colour literals, no new colour tokens; `src/lib/themeContrast.test.ts` stays untouched.
- No filesystem change and no change to `projects.path`; the rename is a display label only.
- The chat header stays outside `chat-scroll` (`ChatView.tsx:211-232`); no pinning change.
- The OpenCode server's session title is not touched.
- Gates: `cd frontend && npm test && npm run build`; `cd backend && uv run pytest && uv run ruff check .`.

## Review Focus

1. **Escape while a reply is streaming.** `useEscapeStop` listens on `window` and ignores only `event.defaultPrevented` (`useEscapeStop.ts:14`). The editors must cancel the edit and prevent the key from aborting the run. Pinned in Task 2.
2. **Blank or whitespace-only name.** No PATCH, editor stays open, the old label is untouched. Pinned in Task 1 (422) and Task 2.
3. **A failed save.** The editor stays open with the error visible and the label unchanged; Enter plus the resulting blur must not send two PATCHes. Pinned in Task 2.
4. **Stale project label.** `threads` embed `project_name` through a join (`services/threads.py:12`); App must refresh both projects and threads after a project rename. Pinned in Task 3.
5. **Long titles and deep paths.** The header truncates, the header actions stay reachable, and the full path remains in the `title` tooltip. Pinned in Task 2.

---

### Task 1: Backend project label rename

**Files:**
- Modify: `backend/app/services/projects.py`
- Modify: `backend/app/api/projects.py`
- Test: `backend/tests/test_projects.py`

**Interfaces:**
- Produces: `projects_service.rename_project(conn, project_id: int, name: str) -> Project`; `PATCH /api/projects/{project_id}` with `{"name": str}` → `Project` (200), blank → 422, unknown → 404.

- [ ] **Step 1: Write the failing route tests**

Append to `backend/tests/test_projects.py`:

```python
def test_rename_project_persists_and_trims(client: TestClient, root: Path) -> None:
    project = client.post("/api/projects", json={"path": str(root / "project-a")}).json()

    patched = client.patch(f"/api/projects/{project['id']}", json={"name": "  Renamed  "})

    assert patched.status_code == 200
    body = patched.json()
    assert body["name"] == "Renamed"
    assert body["path"] == project["path"]
    assert client.get("/api/projects").json()[0]["name"] == "Renamed"


def test_rename_blank_project_rejected(client: TestClient, root: Path) -> None:
    project = client.post("/api/projects", json={"path": str(root / "project-a")}).json()

    assert client.patch(f"/api/projects/{project['id']}", json={"name": "   "}).status_code == 422


def test_rename_unknown_project_is_404(client: TestClient) -> None:
    assert client.patch("/api/projects/999", json={"name": "x"}).status_code == 404
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_projects.py -q`
Expected: FAIL — 405 (no PATCH route) for all three.

- [ ] **Step 3: Implement `rename_project` in `backend/app/services/projects.py`**

```python
def rename_project(conn: sqlite3.Connection, project_id: int, name: str) -> Project:
    """Set a project's display label; the folder on disk is untouched."""
    get_project(conn, project_id)
    cleaned = name.strip()
    if not cleaned:
        raise ValueError("Name must not be empty.")
    conn.execute("UPDATE projects SET name = ? WHERE id = ?", (cleaned, project_id))
    conn.commit()
    return get_project(conn, project_id)
```

- [ ] **Step 4: Add the route and body model in `backend/app/api/projects.py`**

```python
class ProjectRename(pydantic.BaseModel):
    """Body for renaming a project's display label."""

    name: str


@router.patch("/{project_id}", response_model=Project)
def rename_project(project_id: int, body: ProjectRename, conn: Conn) -> Project:
    try:
        return projects_service.rename_project(conn, project_id, body.name)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
    except projects_service.ProjectNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)
        ) from exc
```

- [ ] **Step 5: Run the tests and lint**

Run: `cd backend && uv run pytest tests/test_projects.py -q && uv run ruff check app tests`
Expected: PASS; ruff clean.

- [ ] **Step 6: Commit**

```bash
git add backend/app/services/projects.py backend/app/api/projects.py backend/tests/test_projects.py
git commit -m "feat(projects): rename a project display label"
```

---

### Task 2: Header inline editors and project context

**Files:**
- Create: `frontend/src/hooks/useInlineEdit.ts`
- Modify: `frontend/src/components/Breadcrumb.tsx`
- Modify: `frontend/src/components/ChatView.tsx`
- Test: `frontend/src/components/ChatView.test.tsx`

**Interfaces:**
- Produces: `useInlineEdit(value: string, onSave?: (next: string) => void | Promise<void>) -> { editing: boolean; draft: string; error: string | null; start(): void; cancel(): void; change(value: string): void; commit(): Promise<void> }`.
- Produces: `BreadcrumbItem.onRename?: (next: string) => void | Promise<void>` (final crumb only).
- Produces: `ChatViewProps.onRenameTitle?: (title: string) => void | Promise<void>` and `ChatViewProps.onRenameProject?: (name: string) => void | Promise<void>`.
- Layout: `Home / <title> ✎ · <project> (<path>) ✎`; the project context carries `data-testid="project-context"`.

- [ ] **Step 1: Update the existing header tests and write the new failing tests**

In `frontend/src/components/ChatView.test.tsx`:

1. In `keeps the conversation header outside the scrolling transcript`, replace the in-trail project query with:

```tsx
expect(
  within(header).getByRole('button', { name: /personal-chatbot/ }).getAttribute('title'),
).toBe('/home/vito/code/personal-chatbot')
```

2. In `navigates from the conversation breadcrumb to Home and its project`, click the project button within the header, not the trail.

3. In `shows a two-part breadcrumb for a local chat without a project`, also assert:

```tsx
expect(screen.queryByTestId('project-context')).toBeNull()
```

4. Add these tests:

```tsx
it('test_header_shows_the_project_path_beside_the_title', () => {
  render(
    <ChatView
      threadId={9}
      threadTitle="ux fix"
      projectName="personal-chatbot"
      projectPath="/home/vito/code/personal-chatbot"
      chat={makeChat([])}
    />,
  )

  const context = screen.getByTestId('project-context')
  expect(within(context).getByText(/\/home\/vito\/code\/personal-chatbot/)).toBeTruthy()
  expect(
    within(context).getByRole('button', { name: /personal-chatbot/ }).getAttribute('title'),
  ).toBe('/home/vito/code/personal-chatbot')
})

it('test_renames_the_chat_title_from_the_header', async () => {
  const onRenameTitle = vi.fn().mockResolvedValue(undefined)
  render(
    <ChatView
      threadId={9}
      threadTitle="Fix the header"
      chat={makeChat([])}
      onRenameTitle={onRenameTitle}
    />,
  )

  await userEvent.click(screen.getByRole('button', { name: 'Rename chat' }))
  const input = screen.getByLabelText('Rename chat') as HTMLInputElement
  await userEvent.clear(input)
  await userEvent.type(input, '  New name  {Enter}')

  expect(onRenameTitle).toHaveBeenCalledTimes(1)
  expect(onRenameTitle).toHaveBeenCalledWith('New name')
  expect(screen.getByRole('heading', { name: 'Fix the header' })).toBeTruthy()
})

it('test_escape_cancels_the_title_edit_and_prevents_the_stop_key', async () => {
  const onRenameTitle = vi.fn()
  render(
    <ChatView
      threadId={9}
      threadTitle="Fix the header"
      chat={makeChat([])}
      onRenameTitle={onRenameTitle}
    />,
  )

  await userEvent.click(screen.getByRole('button', { name: 'Rename chat' }))
  const input = screen.getByLabelText('Rename chat')
  expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(false)

  expect(onRenameTitle).not.toHaveBeenCalled()
  expect(screen.getByRole('heading', { name: 'Fix the header' })).toBeTruthy()
})

it('test_a_blank_title_keeps_the_editor_open', async () => {
  const onRenameTitle = vi.fn()
  render(
    <ChatView
      threadId={9}
      threadTitle="Fix the header"
      chat={makeChat([])}
      onRenameTitle={onRenameTitle}
    />,
  )

  await userEvent.click(screen.getByRole('button', { name: 'Rename chat' }))
  const input = screen.getByLabelText('Rename chat')
  await userEvent.clear(input)
  await userEvent.type(input, '   {Enter}')

  expect(onRenameTitle).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Rename chat')).toBeTruthy()
})

it('test_renames_the_project_label_from_the_header', async () => {
  const onRenameProject = vi.fn().mockResolvedValue(undefined)
  render(
    <ChatView
      threadId={9}
      threadTitle="Fix the header"
      projectName="personal-chatbot"
      projectPath="/home/vito/code/personal-chatbot"
      chat={makeChat([])}
      onRenameProject={onRenameProject}
    />,
  )

  await userEvent.click(screen.getByRole('button', { name: 'Rename project' }))
  const input = screen.getByLabelText('Rename project')
  await userEvent.clear(input)
  await userEvent.type(input, 'renamed{Enter}')

  expect(onRenameProject).toHaveBeenCalledWith('renamed')
})

it('test_a_failed_title_rename_keeps_the_editor_and_shows_the_error', async () => {
  const onRenameTitle = vi.fn().mockRejectedValue(new Error('Nope'))
  render(
    <ChatView
      threadId={9}
      threadTitle="Fix the header"
      chat={makeChat([])}
      onRenameTitle={onRenameTitle}
    />,
  )

  await userEvent.click(screen.getByRole('button', { name: 'Rename chat' }))
  const input = screen.getByLabelText('Rename chat')
  await userEvent.clear(input)
  await userEvent.type(input, 'X{Enter}')

  expect((await screen.findByRole('alert')).textContent).toContain('Nope')
  expect(screen.getByLabelText('Rename chat')).toBeTruthy()
})

it('test_long_titles_and_paths_keep_the_full_path_and_the_actions', () => {
  const path = '/home/vito/' + 'deep/'.repeat(30) + 'project'
  render(
    <ChatView
      threadId={9}
      threadTitle={'T'.repeat(200)}
      projectName={'p'.repeat(80)}
      projectPath={path}
      chat={makeChat([])}
    />,
  )

  const context = screen.getByTestId('project-context')
  expect(
    within(context).getByRole('button', { name: /p{80}/ }).getAttribute('title'),
  ).toBe(path)
  expect(screen.getByRole('button', { name: /Copy chat/ })).toBeTruthy()
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd frontend && npm test -- src/components/ChatView.test.tsx`
Expected: FAIL — no `Rename chat` / `Rename project` buttons and no `project-context`.

- [ ] **Step 3: Create `frontend/src/hooks/useInlineEdit.ts`**

Implement exactly this contract:

```ts
export interface InlineEditState {
  editing: boolean
  draft: string
  error: string | null
  start: () => void
  cancel: () => void
  change: (value: string) => void
  commit: () => Promise<void>
}

export function useInlineEdit(
  value: string,
  onSave?: (next: string) => void | Promise<void>,
): InlineEditState
```

Behavior: `start` copies `value` into the draft and clears the error; `cancel` restores `value` and closes; `change` sets the draft; `commit` trims, returns on a blank draft, closes without saving when unchanged, otherwise calls `onSave` once (guard concurrent calls with a ref), closes on success, and on failure stores `error.message` (fallback `Could not save.`) and reopens the editor.

- [ ] **Step 4: Add the final-crumb editor to `frontend/src/components/Breadcrumb.tsx`**

Add `onRename?: (next: string) => void | Promise<void>` to `BreadcrumbItem`. When the final item has `onRename`, render a small `RenameableHeading` instead of the bare `h1`:

```tsx
<div className="flex min-w-0 items-center gap-[var(--space-1)]">
  <h1 className="truncate text-base font-medium" style={{ color: 'var(--ink)' }} title={item.title}>
    {item.label}
  </h1>
  <button type="button" aria-label="Rename chat" title="Rename chat"
    className="shrink-0 rounded-[var(--radius-sm)] px-[var(--space-1)] leading-none text-sm"
    style={{ color: 'var(--ink-faint)' }} onClick={edit.start}>
    ✎
  </button>
</div>
```

While editing, render an input labelled `Rename chat` with `autoFocus`, value `edit.draft`, the SessionRow input classes (`SessionRow.tsx:195-204`), and this key handling:

```tsx
onKeyDown={(event) => {
  if (event.key === 'Enter') {
    event.preventDefault()
    void edit.commit()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    edit.cancel()
  }
}}
onBlur={() => void edit.commit()}
```

Render `edit.error` as `<span role="alert" className="text-xs" style={{ color: 'var(--danger)' }}>` under the input. Items without `onRename` keep the current bare `h1`.

- [ ] **Step 5: Build the header layout in `frontend/src/components/ChatView.tsx`**

1. Add the two props and pass them to `ChatHeader`:

```ts
/** Renames the current thread title; enables the header pencil. */
onRenameTitle?: (title: string) => void | Promise<void>
/** Renames the project's display label; enables the project pencil. */
onRenameProject?: (name: string) => void | Promise<void>
```

2. In `ChatHeader`, build `items` as `[{ label: 'Home', onClick: onHome }, { label: title, onRename: onRenameTitle }]` (drop the project item from the trail).

3. Wrap the left side:

```tsx
<div className="flex min-w-0 flex-wrap items-center gap-[var(--space-2)]">
  <Breadcrumb items={items} />
  {projectName && (
    <>
      <span aria-hidden="true" style={{ color: 'var(--ink-faint)' }}>·</span>
      <ProjectContext
        name={projectName}
        path={projectPath}
        onSelect={onSelectProject}
        onRename={onRenameProject}
      />
    </>
  )}
</div>
```

4. Add a `ProjectContext` component in the same file, using `useInlineEdit`:

- Resting: `<div data-testid="project-context" className="flex min-w-0 items-center gap-[var(--space-1)]">` containing a name button (`min-w-0 truncate text-sm`, colour `--ink-muted`, `title={path}`, `onClick={onSelect}`) whose content is the name plus ` <span className="text-xs" style={{ color: 'var(--ink-faint)' }}>({path})</span>`, then a `Rename project` pencil exactly like the title pencil.
- Editing: an input labelled `Rename project` with the same key/blur/error handling as the title.

5. Keep the existing `.chat-header` actions block unchanged.

- [ ] **Step 6: Run the header tests and type-check**

Run: `cd frontend && npm test -- src/components/ChatView.test.tsx && npx tsc -b`
Expected: PASS; `tsc` clean.

- [ ] **Step 7: Commit**

```bash
git add frontend/src/hooks/useInlineEdit.ts frontend/src/components/Breadcrumb.tsx frontend/src/components/ChatView.tsx frontend/src/components/ChatView.test.tsx
git commit -m "feat(chat): inline rename in the header and the project path"
```

---

### Task 3: Wire header renames to the API

**Files:**
- Modify: `frontend/src/api/projects.ts`
- Modify: `frontend/src/App.tsx`
- Test: `frontend/src/App.test.tsx`

**Interfaces:**
- Consumes: `ChatViewProps.onRenameTitle` / `onRenameProject` from Task 2; `renameThread` (`api/threads.ts:16`); `PATCH /api/projects/{id}` from Task 1.
- Produces: `renameProject(projectId: number, name: string): Promise<Project>`; `App.handleRenameProject(projectId: number, name: string): Promise<void>`.

- [ ] **Step 1: Update the App test mocks and write the failing tests**

In `frontend/src/App.test.tsx`:

1. Add `renameThread: vi.fn()` to the `./api/threads` mock and `renameProject: vi.fn()` to the `./api/projects` mock.

2. In `breadcrumb navigates from a project conversation back to Home and the project`, the project button now lives outside the nav; replace the in-trail query with:

```tsx
const header = screen.getByTestId('chat-header')
const projectCrumb = within(header).getByRole('button', { name: new RegExp(project.name) })
expect(projectCrumb.getAttribute('title')).toBe(project.path)
```

3. Add:

```tsx
it('renames the chat title from the header and refreshes the thread list', async () => {
  const { listAgents } = await import('./api/agents')
  const { listThreads, renameThread, getMessages } = await import('./api/threads')
  const { listProjects } = await import('./api/projects')
  vi.mocked(listAgents).mockResolvedValue([agent])
  vi.mocked(listProjects).mockResolvedValue([])
  vi.mocked(listThreads).mockResolvedValue([thread])
  vi.mocked(renameThread).mockResolvedValue({ ...thread, title: 'Renamed' })
  vi.mocked(getMessages).mockResolvedValue([message])

  render(<App />)
  await userEvent.click(await screen.findByText('First thread'))
  await screen.findByText('Hello from the chat view')

  vi.mocked(listThreads).mockResolvedValue([{ ...thread, title: 'Renamed' }])
  await userEvent.click(within(screen.getByTestId('chat-header')).getByRole('button', { name: 'Rename chat' }))
  const input = screen.getByLabelText('Rename chat')
  await userEvent.clear(input)
  await userEvent.type(input, 'Renamed{Enter}')

  await waitFor(() => expect(vi.mocked(renameThread)).toHaveBeenCalledWith(10, 'Renamed'))
  expect(
    await within(screen.getByTestId('chat-header')).findByRole('heading', { name: 'Renamed' }),
  ).toBeTruthy()
})

it('renames the project label from the header and refreshes projects and threads', async () => {
  const { listAgents } = await import('./api/agents')
  const { listThreads, getMessages } = await import('./api/threads')
  const { listProjects, renameProject } = await import('./api/projects')
  vi.mocked(listAgents).mockResolvedValue([agent])
  vi.mocked(listProjects).mockResolvedValue([project])
  vi.mocked(listThreads).mockResolvedValue([
    { ...thread, project_id: 1, project_name: project.name },
  ])
  vi.mocked(renameProject).mockResolvedValue({ ...project, name: 'Renamed project' })
  vi.mocked(getMessages).mockResolvedValue([message])

  render(<App />)
  await userEvent.click(await screen.findByText('First thread'))
  await screen.findByText('Hello from the chat view')

  vi.mocked(listProjects).mockResolvedValue([{ ...project, name: 'Renamed project' }])
  vi.mocked(listThreads).mockResolvedValue([
    { ...thread, project_id: 1, project_name: 'Renamed project' },
  ])
  await userEvent.click(
    within(screen.getByTestId('chat-header')).getByRole('button', { name: 'Rename project' }),
  )
  const input = screen.getByLabelText('Rename project')
  await userEvent.clear(input)
  await userEvent.type(input, 'Renamed project{Enter}')

  await waitFor(() =>
    expect(vi.mocked(renameProject)).toHaveBeenCalledWith(1, 'Renamed project'),
  )
  expect(
    within(await screen.findByTestId('project-context')).getByText(/Renamed project/),
  ).toBeTruthy()
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd frontend && npm test -- src/App.test.tsx`
Expected: FAIL — `renameProject` is not called and the title does not refresh (App does not pass the new props).

- [ ] **Step 3: Add `renameProject` to `frontend/src/api/projects.ts`**

```ts
export function renameProject(projectId: number, name: string): Promise<Project> {
  return request<Project>(`/api/projects/${projectId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  })
}
```

Import `request` alongside the existing helpers; do not use a raw colour or a new dependency.

- [ ] **Step 4: Wire App**

1. Import `renameProject` with the existing project helpers.
2. Add beside `handleRenameThread` (`App.tsx:608`):

```ts
const handleRenameProject = useCallback(
  async (projectId: number, name: string) => {
    await renameProject(projectId, name)
    const [nextProjects, nextThreads] = await Promise.all([
      listProjects(),
      listThreads(),
    ])
    setProjects(nextProjects)
    setThreads(nextThreads)
  },
  [],
)
```

3. Define `const activeProjectId = activeThread?.project_id ?? null` near `activeThread` (`App.tsx:209`).

4. Pass to `ChatView`:

```tsx
onRenameTitle={
  activeThread ? (title) => handleRenameThread(activeThread.id, title) : undefined
}
onRenameProject={
  activeProjectId !== null
    ? (name) => handleRenameProject(activeProjectId, name)
    : undefined
}
```

- [ ] **Step 5: Run the App tests and type-check**

Run: `cd frontend && npm test -- src/App.test.tsx && npx tsc -b`
Expected: PASS; `tsc` clean.

- [ ] **Step 6: Run the full gates**

Run: `cd frontend && npm test && npm run build`
Expected: all tests pass; build succeeds.
Run: `cd backend && uv run pytest && uv run ruff check .`
Expected: all tests pass; ruff clean.

- [ ] **Step 7: Commit**

```bash
git add frontend/src/api/projects.ts frontend/src/App.tsx frontend/src/App.test.tsx
git commit -m "feat(chat): wire header renames to the API"
```

---

## Self-Review

- **Spec coverage:** display-only project rename (Task 1), title + project editors and path display (Task 2), App refresh of projects **and** threads (Task 3), pinned header unchanged, no disk/path change. No gaps.
- **Step scan:** each step names the file, the exact signature or query, and the command/output that proves it. Test bodies are given; implementation bodies appear only where the contract is not obvious (`rename_project`, the hook).
- **Type consistency:** `onRename` (BreadcrumbItem) → `onRenameTitle` / `onRenameProject` (ChatView) → `handleRenameThread` / `handleRenameProject` (App) → `renameThread` / `renameProject` (API). `activeProjectId` narrows to `number` inside the callback.
- **Review Focus:** Escape → Task 2 `defaultPrevented`; blank → Tasks 1/2; failure → Task 2; stale join → Task 3; long values → Task 2.
- **Proportion:** three tasks; plan ≈ 1.5× the spec, mostly test code.
