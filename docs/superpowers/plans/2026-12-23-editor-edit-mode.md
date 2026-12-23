# Editor Edit Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the code pane edit and save a workspace text file, refusing to clobber a version that changed on disk.

**Architecture:** `GET /api/opencode/workspace/file` starts reporting a content `revision` (SHA-256) and whether the file is `writable`; a new `PUT` of the same route does best-effort compare-and-swap with an atomic write and answers `409` with the disk's state when the revision moved on. Unsaved text lives in a module store above `CodePane`, keyed `threadId + path`, and CodeMirror mounts editable only for writable files.

**Tech Stack:** FastAPI + pydantic (backend), React 19 + Vite + CodeMirror 6 + vitest/jsdom (frontend).

**Spec:** `docs/superpowers/specs/2026-12-23-editor-edit-mode-design.md`

## Global Constraints

- Backend commands run as `.venv/bin/python -m pytest …` and `.venv/bin/ruff check app tests` from `backend/`; plain `python` does not exist on this machine.
- Never `git add -A`, `git add .`, or `git commit -a`. Every commit lists explicit paths.
- No raw colours in components; `frontend/src/lib/noRawColors.test.ts` guards it. Use `--danger`, `--danger-soft`, `--ink`, `--ink-muted`, `--ink-faint`, `--edge`, `--surface`, `--accent`.
- No `basicSetup`, no `@codemirror/theme-one-dark`; `frontend/src/lib/cmTheme.ts` stays the only colour source.
- Workspace paths always go through `_guarded_path` (`backend/app/api/opencode.py`): relative only, no `..`, no skip dirs, no `.env` by name or resolved target, must resolve inside the workspace.
- Buffers are never written to `localStorage` and never logged.
- `MAX_PREVIEW_BYTES = 512 * 1024`, `BINARY_SNIFF_BYTES = 8192` — copied from the backend, not re-invented.

## Review Focus

1. **A file that became binary, oversized or deleted on disk while it was open** — the user must get the conflict choice, never a silent overwrite and never a dead `400`. Task 2 and Task 8 pin it.
2. **A file with no trailing newline, or with CRLF endings** — typing one character and saving must not rewrite the whole file's endings or add a newline. Task 4 pins it.
3. **A symlinked text file inside the workspace** — it opens for reading and must open read-only, not fail at save time. Task 1 pins it.
4. **Two threads whose workspaces both contain `a.py`** — edits must not leak across the thread boundary. Task 4 and Task 9 pin it.
5. **The assistant rewriting the same file between load and save** — a `409` banner, no clobber. Task 2 and Task 8 pin it.

---

### Task 1: `GET /workspace/file` reports revision and writability

**Files:**
- Modify: `backend/app/api/opencode.py` (`WorkspaceFileResponse`, `workspace_file`, `_guarded_path` message)
- Test: `backend/tests/test_opencode.py`

**Interfaces:**
- Consumes: existing `_guarded_path(workspace, path) -> tuple[str, Path]`, `MAX_PREVIEW_BYTES`, `BINARY_SNIFF_BYTES`.
- Produces: `WorkspaceFileResponse` gains `revision: str | None`, `writable: bool`, `read_only_reason: str | None` (`"binary" | "too_large" | "symlink"`); helpers `_revision(data: bytes) -> str` and `_read_only_reason(workspace: Path, relative: str, data: bytes, size: int) -> str | None`.

- [ ] **Step 1: Write the failing tests**

Add to `backend/tests/test_opencode.py`, following the `test_workspace_file_reads_text_and_unicode` setup (tmp workspace + `resolve_allowed` monkeypatch + `_thread_for_workspace`):

```python
def test_workspace_file_reports_revision_and_writable(...):
    # "a\n" written to disk
    body = client.get(...).json()
    assert body["revision"] == hashlib.sha256(b"a\n").hexdigest()
    assert body["writable"] is True
    assert body["read_only_reason"] is None

def test_workspace_file_marks_binary_and_oversized_unwritable(...):
    # b"\x00"*8 and b"x" * (MAX_PREVIEW_BYTES + 1)
    assert body["writable"] is False
    assert body["read_only_reason"] == "binary"      # and "too_large"
    assert body["revision"] is None

def test_workspace_file_marks_symlink_unwritable(...):
    # (workspace / "link.py").symlink_to(workspace / "a.py")
    assert body["writable"] is False
    assert body["read_only_reason"] == "symlink"
    assert body["content"] == "a\n"     # still readable
```

Also update `test_workspace_file_rejects_unsafe_paths` to assert the new `.env` detail string (Step 3 fixes the wording).

- [ ] **Step 2: Run to verify failure**

Run: `cd backend && .venv/bin/python -m pytest tests/test_opencode.py -k "workspace_file" -v`
Expected: FAIL — `KeyError: 'revision'` / `'writable'`.

- [ ] **Step 3: Implement**

- `_revision(data: bytes) -> str` returns `hashlib.sha256(data).hexdigest()`.
- `_read_only_reason(...)` returns `"binary"` when `b"\x00" in data[:BINARY_SNIFF_BYTES]`, `"symlink"` when `(workspace / relative).is_symlink()`, `"too_large"` when `size > MAX_PREVIEW_BYTES`, else `None`. Check symlink first: a symlink to a binary is still a symlink.
- `WorkspaceFileResponse` gains the three fields with defaults `None`, `True`, `None`.
- In `workspace_file`, the `too_large` and `binary` early returns set `writable=False` and the matching reason plus `revision=None`; the success return sets `revision=_revision(data)`, `writable=(reason is None)`.
- In `_guarded_path`, change both `.env` details from `".env files are not previewable"` to `".env files are not available in the editor"` (this string is shared by `GET` and the future `PUT`).

- [ ] **Step 4: Run to verify pass**

Run: `cd backend && .venv/bin/python -m pytest tests/test_opencode.py -q && .venv/bin/ruff check app tests`
Expected: all pass, ruff clean.

- [ ] **Step 5: Commit**

```bash
git add backend/app/api/opencode.py backend/tests/test_opencode.py
git commit -m "feat(workspace): report a file revision and whether it is writable"
```

---

### Task 2: `PUT /workspace/file` writes with compare-and-swap

**Files:**
- Modify: `backend/app/api/opencode.py`
- Test: `backend/tests/test_opencode.py`

**Interfaces:**
- Consumes: Task 1's `_revision`, `_read_only_reason`, updated `_guarded_path` message.
- Produces: `PUT /api/opencode/workspace/file` taking `WorkspaceWriteRequest{thread_id: int, path: str, content: str, revision: str | None}`; returns `WorkspaceFileResponse` on `200`, a JSON `409` body `{detail, revision, size, content, binary, too_large, deleted}` on conflict, `400` for directory/symlink/guard, `404` for an unknown thread or a read of a missing file. Helpers `_current_bytes(resolved: Path) -> bytes | None`, `_conflict_payload(raw: bytes | None) -> dict`, `_atomic_write_bytes(path: Path, data: bytes) -> None`.

- [ ] **Step 1: Write the failing tests**

```python
def test_workspace_file_put_writes_and_returns_new_revision(...):
    before = client.get(...).json()
    response = client.put("/api/opencode/workspace/file", json={
        "thread_id": thread_id, "path": "a.txt",
        "content": "b\n", "revision": before["revision"]})
    assert response.status_code == 200
    assert (workspace / "a.txt").read_text() == "b\n"
    assert response.json()["revision"] == hashlib.sha256(b"b\n").hexdigest()

def test_workspace_file_put_refuses_a_stale_revision(...):
    # write "other\n" directly on disk after the GET
    response = client.put(..., json={"content": "mine\n", "revision": stale})
    assert response.status_code == 409
    body = response.json()
    assert body["content"] == "other\n"
    assert body["revision"] == hashlib.sha256(b"other\n").hexdigest()
    assert (workspace / "a.txt").read_text() == "other\n"   # untouched

def test_workspace_file_put_conflict_reports_deleted_and_binary(...):
    # unlink the file → 409 with deleted True, content None, revision None
    # write b"\x00"*8 → 409 with binary True, content None, revision = sha256

def test_workspace_file_put_revision_null_recreates_only_when_absent(...):
    # file deleted: revision None succeeds; then a second PUT with None → 409

def test_workspace_file_put_is_atomic_and_keeps_mode(...):
    # chmod 0o640, monkeypatch os.replace to raise, assert original intact
    # and no ".a.txt.tmp" left behind

def test_workspace_file_put_rejects_directory_symlink_env_and_unknown_thread(...):
    # 400, 400, 400, 404
```

- [ ] **Step 2: Run to verify failure**

Run: `cd backend && .venv/bin/python -m pytest tests/test_opencode.py -k "workspace_file_put" -v`
Expected: FAIL — `405 Method Not Allowed` (no route yet).

- [ ] **Step 3: Implement**

- `_current_bytes(resolved)` returns `None` when the path is not a file, else `resolved.read_bytes()`.
- `_conflict_payload(raw)` returns the dict above: `deleted=raw is None`, `revision=None` when deleted else `_revision(raw)`, `size=0` when deleted else `len(raw)`, and `content` decoded only when present, under the cap and NUL-free (else `None` with `binary`/`too_large` set).
- `_atomic_write_bytes(path, data)`: write `path.with_name(f".{path.name}.tmp")`, `os.chmod(tmp, path.stat().st_mode)` when the target exists, `os.replace(tmp, path)`; on any exception `tmp.unlink(missing_ok=True)` and re-raise.
- Route order: resolve thread (`404`), `_guarded_path`, refuse a directory or a symlink target (`400`, message `"path is a directory"` / `"path is a symlink"`), read current bytes, compare `_revision(raw)` (with `None` for absent) to the request's `revision`; mismatch → `JSONResponse(status_code=409, content=_conflict_payload(raw))`. On match, write, then **re-read and re-hash immediately before** `_atomic_write_bytes`; a second mismatch returns the same `409`. Adopt the request's `content.encode("utf-8")` verbatim — no newline or encoding rewriting.
- Declare the route `-> WorkspaceFileResponse | JSONResponse` so the `409` body is not reshaped.

- [ ] **Step 4: Run to verify pass**

Run: `cd backend && .venv/bin/python -m pytest -q && .venv/bin/ruff check app tests`
Expected: 309 + new tests pass, ruff clean.

- [ ] **Step 5: Commit**

```bash
git add backend/app/api/opencode.py backend/tests/test_opencode.py
git commit -m "feat(workspace): save a file with a revision check"
```

---

### Task 3: Frontend API types and the write call

**Files:**
- Modify: `frontend/src/api/opencode.ts`
- Test: `frontend/src/api/opencode.test.ts`

**Interfaces:**
- Consumes: Task 1/2 response shapes.
- Produces: `WorkspaceFile` gains `revision: string | null`, `writable: boolean`, `read_only_reason: string | null`; new `WorkspaceWriteInput`, `WorkspaceConflictError` (class extending `Error`, fields `revision: string | null`, `content: string | null`, `size: number`, `binary: boolean`, `too_large: boolean`, `deleted: boolean`), and `writeWorkspaceFile(threadId: number, path: string, content: string, revision: string | null): Promise<WorkspaceFile>`.

- [ ] **Step 1: Write the failing tests**

In `opencode.test.ts`, following the existing `vi.stubGlobal('fetch', …)` pattern:

```ts
it('passes both diff sides through, leaving them nullable')  // existing, unchanged

it('sends a file write with its revision', async () => {
  // fetchMock resolves a WorkspaceFile body
  await writeWorkspaceFile(7, 'a b.txt', 'two\n', 'abc')
  const [url, init] = fetchMock.mock.calls[0]
  expect(url).toBe('/api/opencode/workspace/file')
  expect(init.method).toBe('PUT')
  expect(JSON.parse(init.body)).toEqual({
    thread_id: 7, path: 'a b.txt', content: 'two\n', revision: 'abc',
  })
})

it('turns a 409 into a typed conflict', async () => {
  // 409 body {detail:'file changed on disk', revision:'r2', size:2,
  //           content:'other\n', binary:false, too_large:false, deleted:false}
  await expect(writeWorkspaceFile(7, 'a.txt', 'mine\n', 'old'))
    .rejects.toBeInstanceOf(WorkspaceConflictError)
  // and the error carries content 'other\n' and revision 'r2'
})
```

Also extend the existing read test to assert `revision`/`writable` pass through.

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/api/opencode.test.ts`
Expected: FAIL — `writeWorkspaceFile is not a function`.

- [ ] **Step 3: Implement**

`writeWorkspaceFile` uses `fetch` directly (not `putJSON`): `putJSON` throws `ApiError` with only a `detail` string, and the conflict needs its structured body. `200` → `response.json()` as `WorkspaceFile`; `409` → parse and throw `WorkspaceConflictError`; anything else → `throw new ApiError(response.status, await errorDetail(response))`. Export `errorDetail` from `client.ts` rather than duplicating it.

- [ ] **Step 4: Run to verify pass**

Run: `cd frontend && npx vitest run src/api/opencode.test.ts && npx tsc -b`
Expected: pass, `tsc` clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/api/opencode.ts frontend/src/api/opencode.test.ts frontend/src/api/client.ts
git commit -m "feat(api): write a workspace file, typing the conflict"
```

---

### Task 4: The buffer store and its line-ending rules

**Files:**
- Create: `frontend/src/lib/editBuffers.ts`
- Test: `frontend/src/lib/editBuffers.test.ts`

**Interfaces:**
- Consumes: a `WorkspaceFile`'s `content` and `revision`.
- Produces:
  - `export type Eol = 'lf' | 'crlf' | 'mixed'`
  - `export interface EditBuffer { text: string; savedText: string; revision: string | null; eol: Eol; finalNewline: boolean }`
  - `export function detectEol(content: string): Eol`
  - `export function bufferFromServer(content: string, revision: string | null): EditBuffer` — `text` is the content minus one trailing newline (the rule `viewerDoc` uses), `savedText` equals `text`.
  - `export function savePayload(buffer: EditBuffer): string` — re-applies `finalNewline` and, when `eol === 'crlf'`, maps `\n` to `\r\n`.
  - `export function isDirty(buffer: EditBuffer | undefined): boolean`
  - `export function bufferKey(threadId: number, path: string): string`
  - `export function readBuffer(threadId: number, path: string): EditBuffer | undefined`, `writeBuffer(threadId: number, path: string, buffer: EditBuffer): void`, `dropBuffer(threadId: number, path: string): void`, `dirtyPaths(threadId: number): string[]`, `clearBuffers(): void` (test-only reset).

- [ ] **Step 1: Write the failing tests**

```ts
it('keeps LF and CRLF files byte-identical when they are not retyped')
// for 'a\nb\n', 'a\nb', 'a\r\nb\r\n': savePayload(bufferFromServer(c, 'r')) === c

it('reports mixed endings and saves with the dominant one')
// 'a\r\nb\nc\r\n' → eol 'mixed'; savePayload ends up CRLF

it('treats a text edit as dirty and an identical edit as clean')
it('keeps two threads apart for the same relative path')
// writeBuffer(1,'a.py',…), readBuffer(2,'a.py') === undefined
it('lists only dirty paths for one thread')
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/lib/editBuffers.test.ts`
Expected: FAIL — cannot resolve `./editBuffers`.

- [ ] **Step 3: Implement**

Store is a `Map<string, EditBuffer>`. `detectEol` counts `\r\n` and lone `\n`; `mixed` when both are present. `savePayload` appends `\n` when `finalNewline`, joining CRLF only for `eol === 'crlf'`, and for `mixed` uses whichever ending is more frequent (tie → LF).

- [ ] **Step 4: Run to verify pass**

Run: `cd frontend && npx vitest run src/lib/editBuffers.test.ts`
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/editBuffers.ts frontend/src/lib/editBuffers.test.ts
git commit -m "feat(editor): keep unsaved buffers per thread and path"
```

---

### Task 5: An editable CodeMirror mount

**Files:**
- Modify: `frontend/src/components/CodeMirrorView.tsx`, `frontend/package.json`
- Test: `frontend/src/components/CodeMirrorView.test.tsx`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `CodeMirrorViewProps` gains `editable?: boolean` (default `false`), `reloadToken?: number` (default `0`), `onChange?: (text: string) => void`, `onSave?: () => void`.

- [ ] **Step 1: Write the failing tests**

```ts
// CodeMirrorView.test.tsx
it('types into an editable view and reports the text')
// render <CodeMirrorView path="a.py" content={'a\n'} editable onChange={spy} />
// userEvent.click(.cm-content); user.keyboard('X')
// → onChange called, and its last argument contains 'X'
it('saves on Mod-s only when editable')
// editable: keyboard '{Control>}s{/Control}' → onSave called once
// read-only: same keys → onSave not called, and doc unchanged after typing
it('replaces the document when reloadToken changes')
// content 'one' → rerender content 'two' reloadToken 1 → doc text 'two'
// (the four existing tests stay as they are)
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/components/CodeMirrorView.test.tsx`
Expected: FAIL — typing does not change the doc (`ontentEditable` false), `onSave` undefined.

- [ ] **Step 3: Implement**

- Add `@codemirror/commands` to `dependencies` at the same `^6` range as its siblings (it is already in the lockfile as a transitive dependency of the language packages; if not, install it).
- `extensionsFor(path, editable, onSaveRef)` returns the current set, plus — only when editable — `history()`, `EditorView.editable.of(true)` instead of `false`, `EditorState.readOnly.of(false)`, and `keymap.of([...defaultKeymap, ...historyKeymap, { key: 'Mod-s', run: () => { onSaveRef.current?.(); return true } }])`, plus an `EditorView.updateListener` that calls `onChange` with `update.state.doc.toString()` when `update.docChanged`.
- Mount effect keyed on `path` + `editable` (not `content`). A second effect applies `content` to the doc when `reloadToken` changes, by dispatching a full-document replacement.
- Read-only keeps today's behaviour exactly: recreate on `content` change, no keymap, `editable=false`. The existing four tests must still pass untouched.

- [ ] **Step 4: Run to verify pass**

Run: `cd frontend && npx vitest run src/components/CodeMirrorView.test.tsx && npx tsc -b`
Expected: pass, `tsc` clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/package.json frontend/package-lock.json \
  frontend/src/components/CodeMirrorView.tsx \
  frontend/src/components/CodeMirrorView.test.tsx
git commit -m "feat(editor): mount CodeMirror editable with history and Mod-s"
```

---

### Task 6: `FileViewer` passes editing through and names a read-only file

**Files:**
- Modify: `frontend/src/components/FileViewer.tsx`
- Test: `frontend/src/components/FileViewer.test.tsx`

**Interfaces:**
- Consumes: Task 5's props.
- Produces: `FileViewerFile` gains `writable: boolean` and `read_only_reason: string | null`; `FileViewerProps` gains `editable?: boolean`, `reloadToken?: number`, `eol?: 'lf' | 'crlf' | 'mixed'`, `onChange?: (text: string) => void`, `onSave?: () => void`. Header renders, only when `editable === false` and `file.writable === false`, a short `read-only` hint whose `title` is the reason; and, when `eol === 'mixed'`, the notice `mixed line endings — saving will use ${this eol's dominant ending}` in `--ink-faint`.

- [ ] **Step 1: Write the failing tests**

```ts
it('mounts the editor editable and forwards the props')
// file.writable true → .cm-content has contenteditable="true"
it('shows the read-only hint with its reason')
// writable false, read_only_reason 'symlink' → text "read-only", title "symlink"
it('warns about mixed line endings before saving', ...)
// eol 'mixed' → header contains "mixed line endings"
it('keeps binary and too-large messages')
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/components/FileViewer.test.tsx`
Expected: FAIL — no hint, not editable.

- [ ] **Step 3: Implement**

Pass `editable`, `reloadToken`, `onChange`, `onSave` straight to `CodeMirrorView`. Hint markup: `<span title={reason} style={{ color: 'var(--ink-faint)' }} className="flex-none text-[0.7rem]">read-only</span>` placed beside the byte count; the mixed-endings notice sits next to it in the same style.

- [ ] **Step 4: Run to verify pass**

Run: `cd frontend && npx vitest run src/components/FileViewer.test.tsx && npx tsc -b`
Expected: pass, clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/FileViewer.tsx frontend/src/components/FileViewer.test.tsx
git commit -m "feat(editor): pass editability through the file viewer"
```

---

### Task 7: Dirty tabs and saving from the pane

**Files:**
- Modify: `frontend/src/components/CodeTabs.tsx`, `frontend/src/components/CodePane.tsx`
- Test: `frontend/src/components/CodeTabs.test.tsx`, `frontend/src/components/CodePane.test.tsx`

**Interfaces:**
- Consumes: Task 4's store (`readBuffer`, `writeBuffer`, `isDirty`, `bufferFromServer`, `savePayload`, `dirtyPaths`), Task 3's `writeWorkspaceFile`, Task 6's `FileViewer` props.
- Produces: `CodeTabsProps` gains `dirty?: ReadonlySet<string>`; the active tab's text becomes `${basename}●` when dirty (the `●` in `aria-hidden` span). `CodePane` keeps the buffer in sync on load and edit, sends `Mod-s`, adopts the returned revision, and bumps `gitKey`/`diffKey` on success.

- [ ] **Step 1: Write the failing tests**

```ts
// CodeTabs.test.tsx
it('marks a dirty tab')
// render open ['a.py','b.ts'] dirty new Set(['a.py']) → tab "a.py" textContent contains '●'

// CodePane.test.tsx (existing renderPane helper; readWorkspaceFile mocked)
it('keeps typed text when switching tabs and back')
// open a.py, type into .cm-content, select b.ts, reselect a.py
// → .cm-content text still contains the typed text (the refetch is not adopted)
it('saves on Mod-s with the loaded revision')
// mock writeWorkspaceFile resolving revision 'r2'; keyboard Mod-s
// → called with (threadId, 'a.py', 'x\n', 'r1'); tab's ● disappears
it('saves a CRLF file back with CRLF')
// server content 'x\r\n' → save payload ends with '\r\n'
it('tells the header when the file has mixed endings')
// server content 'a\r\nb\n' → FileViewer receives eol 'mixed'
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/components/CodeTabs.test.tsx src/components/CodePane.test.tsx`
Expected: FAIL — no dot, typing lost on tab switch, save not called.

- [ ] **Step 3: Implement**

- `CodePane`: derive `buffer = active === null ? undefined : readBuffer(threadId, active)`; feed `FileViewer` a file whose `content` is `buffer?.text ?? file.content`, and pass `eol={buffer?.eol}`. `onChange` writes a buffer with the new `text`. The load effect (lines ~253–271) *adopts* the server text with `bufferFromServer` only when no buffer exists or it is clean; when a dirty buffer's `revision` differs from the fetched one, set the conflict state (Task 8 renders it) and leave the text alone.
- `save()`: reads `readBuffer(threadId, active)` at call time (never a captured render), then `savePayload(buffer)` → `writeWorkspaceFile(threadId, active, payload, buffer.revision)` → on success `writeBuffer(… bufferFromServer(result.content, result.revision))`, `setGitKey`, `setDiffKey`.
- The first keystroke has no buffer yet: `onChange` creates one with `{ ...bufferFromServer(file.content, file.revision), text }`, so the buffer always carries the revision the text was built on.
- `CodeTabs`: dot as above; `CodePane` passes `new Set(dirtyPaths(threadId))`.
- The `●` must not break existing tab queries by accessible name: keep the accessible name `basename` and put the dot in an `aria-hidden` span.

- [ ] **Step 4: Run to verify pass**

Run: `cd frontend && npx vitest run src/components/CodeTabs.test.tsx src/components/CodePane.test.tsx && npx tsc -b`
Expected: pass, clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/CodeTabs.tsx frontend/src/components/CodeTabs.test.tsx \
  frontend/src/components/CodePane.tsx frontend/src/components/CodePane.test.tsx
git commit -m "feat(editor): keep buffers across tabs and save with Mod-s"
```

---

### Task 8: The conflict banner

**Files:**
- Create: `frontend/src/components/ConflictBanner.tsx`
- Modify: `frontend/src/components/CodePane.tsx`, `frontend/src/components/FileViewer.tsx`
- Test: `frontend/src/components/ConflictBanner.test.tsx`, `frontend/src/components/CodePane.test.tsx`

**Interfaces:**
- Consumes: Task 3's `WorkspaceConflictError`, Task 4's `bufferFromServer`/`writeBuffer`/`dropBuffer`.
- Produces: `export interface ConflictState { path: string; revision: string | null; content: string | null; size: number; binary: boolean; too_large: boolean; deleted: boolean }` and `export function ConflictBanner({ conflict, onReloadTheir, onKeepMine }: { conflict: ConflictState; onReloadTheir: () => void; onKeepMine: () => void })`. "Reload their version" is not rendered when `deleted` or `content === null`.

- [ ] **Step 1: Write the failing tests**

```ts
// ConflictBanner.test.tsx
it('offers both choices for a normal conflict')
it('offers only Keep mine when the file was deleted or is not text')
it('uses tokens, not raw colours')

// CodePane.test.tsx
it('shows the banner when a save conflicts and keeps the typed text')
// writeWorkspaceFile rejects with WorkspaceConflictError(content 'other\n', revision 'r2')
it('keep mine re-sends with the new revision')
// second call args → revision 'r2'
it('reload their version replaces the buffer with the disk text')
// .cm-content contains 'other'
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/components/ConflictBanner.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Banner: a `role="status"` row above `FileViewer` (rendered by `CodePane` between `CodeTabs` and the viewer) using `background-color: var(--danger-soft)` and `color: var(--danger)`; sentence `` `${path} changed on disk since you opened it.` `` plus the two buttons. "Keep mine" calls `writeWorkspaceFile` with `conflict.revision` (`null` when `deleted`); success adopts the buffer and clears the banner, a second conflict replaces `ConflictState`. "Reload their version" wraps in `window.confirm('Discard your unsaved changes?')`, then `writeBuffer(… bufferFromServer(conflict.content!, conflict.revision))` and bumps `reloadToken`.

- [ ] **Step 4: Run to verify pass**

Run: `cd frontend && npx vitest run src/components/ConflictBanner.test.tsx src/components/CodePane.test.tsx src/lib/noRawColors.test.ts && npx tsc -b`
Expected: pass, clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/ConflictBanner.tsx frontend/src/components/ConflictBanner.test.tsx \
  frontend/src/components/CodePane.tsx frontend/src/components/CodePane.test.tsx \
  frontend/src/components/FileViewer.tsx
git commit -m "feat(editor): resolve a save conflict with a choice"
```

---

### Task 9: Leaving, reloading and the tab bar

**Files:**
- Modify: `frontend/src/components/CodePane.tsx`, `frontend/src/App.tsx`
- Test: `frontend/src/lib/editBuffers.test.ts`, `frontend/src/components/CodePane.test.tsx`

**Interfaces:**
- Consumes: Task 4's `dropBuffer`/`dirtyPaths`, existing `reconcileTabs(tabs, files, keep)` in `CodePane.tsx`.
- Produces: closing a dirty tab confirms first; `reconcileTabs` keeps dirty paths; a `beforeunload` listener warns while any thread has a dirty buffer.

**Correction to the spec, deliberate:** the spec asks to confirm when closing the pane or leaving a thread. The buffer store outlives both, so no text is lost there and a prompt would be noise; the `beforeunload` guard covers the only case where text really disappears (a page reload). Everything else about the spec's "leaving" section is implemented as written.

- [ ] **Step 1: Write the failing tests**

```ts
// CodePane.test.tsx
it('asks before closing a dirty tab')
// window.confirm mocked false → tab still open; true → tab gone, buffer gone
it('keeps a dirty path that vanished from the listing')
// dirty a.py, refresh listing without it → tab remains
it('keeps the same path in two threads apart')
// render thread 1, type; rerender thread 2 same path → editor shows the server text
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/components/CodePane.test.tsx -t "dirty"`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `closeTab`: if `isDirty(readBuffer(threadId, path))` and `!window.confirm(\`Discard unsaved changes to ${path}?\`)` → return. On success `dropBuffer`.
- `reconcileTabs` call site: add `dirtyPaths(threadId)` to the `keep` set.
- `App.tsx`: a `useEffect` adding `beforeunload` when `dirtyPaths(activeThreadId ?? 0).length > 0`, with `event.preventDefault()` and `event.returnValue = ''`.
- Thread isolation needs no extra code if `readBuffer` is keyed by `threadId`; the test proves it.

- [ ] **Step 4: Run to verify pass**

Run: `cd frontend && npx vitest run src/components/CodePane.test.tsx src/lib/editBuffers.test.ts && npx tsc -b`
Expected: pass, clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/CodePane.tsx frontend/src/components/CodePane.test.tsx \
  frontend/src/App.tsx
git commit -m "feat(editor): protect unsaved text on close and reload"
```

---

### Task 10: Whole-suite verification

**Files:** none created; this task proves the branch.

- [ ] **Step 1: Run the full frontend suite**

Run: `cd frontend && npx vitest run`
Expected: all pass, no `.only`, count above the current 502.

- [ ] **Step 2: Typecheck and build**

Run: `cd frontend && npx tsc -b && npm run build`
Expected: clean, `✓ built in …`.

- [ ] **Step 3: Run the full backend suite**

Run: `cd backend && .venv/bin/python -m pytest -q && .venv/bin/ruff check app tests`
Expected: all pass, ruff clean.

- [ ] **Step 4: Manual browser check**

Restart `scripts/dev.sh` on this branch, open http://localhost:5173, and confirm: type in a file, see `●`, `Mod-s`, dot clears; change the file from a terminal, save again, see the banner; open a symlink and see `read-only`.

- [ ] **Step 5: Commit any fix and report**

No commit unless a fix was needed; report the four command outputs verbatim.
