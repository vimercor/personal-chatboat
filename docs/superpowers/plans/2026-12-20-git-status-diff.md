# Editor pane — git status and diff: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `⎇ N` button in the editor pane lists the workspace's changed files and opens a unified diff of any one of them against `HEAD`.

**Architecture:** Two read-only FastAPI routes run git in the thread's workspace (`status --porcelain -z`, `diff HEAD -- <path>`) and return JSON; React renders the list in the existing left sidebar (`Changes | Files` switch) and a new `DiffView` beside the tabs. A `Diff | File` toggle in the diff header reuses the existing viewer.

**Tech Stack:** FastAPI + subprocess, pytest; React 19 + Vite + vitest + Testing Library; highlight.js (file view only).

**Spec:** `docs/superpowers/specs/2026-12-20-git-status-diff-design.md`

## Global Constraints

- Read-only: no `git add`, `commit`, `checkout`, `reset`, `stash`, or any repo write.
- No new dependencies (backend or frontend).
- No raw colour literals in `.ts`/`.tsx`; tokens only (`noRawColors.test.ts`).
- `.env` files are refused by the diff route exactly as by `/workspace/file`.
- Subprocesses: argument lists, no shell, `timeout=5`, `capture_output=True`.
- Git is optional at runtime: missing git → 503 with a message; the pane still works.
- `npm run build`, `npm test`, `pytest`, `ruff` stay clean.
- Status paths and diff paths are **workspace-relative**; `.git` and skip dirs never appear.

## Review Focus

1. A workspace that is a **subfolder of a repo** — rows must read `a.txt`, not `sub/a.txt`, and clicking must return a patch, not an empty one.
2. A **deleted file** — appears as `D`, its diff opens the deletion, and `↻` does not close that tab.
3. **No commits yet** (`git init`, then staged files) — status shows `A` rows and the diff shows the whole file, not a 500.
4. **`.env` / `.env.local` modified** — never listed, and `/git/diff` refuses it when asked directly.
5. A **binary or huge changed file** — the binary line passes through and the patch is capped, so the pane never hangs.
6. **Not a repo / no git installed** — no button (not a repo) or a visible message (no git), never a broken pane.

---

### Task 1: Backend — git runner and status route

**Files:**
- Modify: `backend/app/api/opencode.py` (imports at top; helpers beside `_workspace_listing`; route after `workspace_listing`)
- Test: `backend/tests/test_opencode.py` (after `test_workspace_listing_reports_truncation`, near `_thread_for_workspace`)

**Interfaces:**
- Consumes: `opencode_threads_service.get_opencode_thread(conn, thread_id)`, `Path`, `subprocess`, `HTTPException`, `_SKIP_DIRS`, `_is_env_file`, existing `Conn` dependency, `_thread_for_workspace(client, workspace)` test helper.
- Produces:
  - `_GIT_TIMEOUT = 5.0`, `_MAX_STATUS_FILES = 2000`
  - `_run_git(workspace: Path, args: list[str]) -> subprocess.CompletedProcess[bytes]`
  - `_git_toplevel(workspace: Path) -> Path | None`
  - `_status_letter(xy: str) -> str` returning `"M" | "A" | "D" | "U" | "C"`
  - `_workspace_relative(status_path: str, workspace: Path, repo: Path) -> str | None`
  - `GET /api/opencode/git/status?thread_id=` → `{workspace: str, repo: str | null, is_repo: bool, files: [{path: str, status: str}], truncated: bool}`

- [ ] **Step 1: Write the failing tests** (in `backend/tests/test_opencode.py`)

```python
def _git(workspace: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-C", str(workspace), *args], check=True, capture_output=True
    )


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    workspace = tmp_path / "repo"
    workspace.mkdir()
    _git(workspace, "init", "-q")
    _git(workspace, "config", "user.email", "t@example.com")
    _git(workspace, "config", "user.name", "t")
    _git(workspace, "config", "commit.gpgsign", "false")
    (workspace / "a.txt").write_text("one\n")
    (workspace / "gone.txt").write_text("bye\n")
    _git(workspace, "add", "-A")
    _git(workspace, "commit", "-qm", "one")
    return workspace


@pytest.mark.parametrize(
    ("xy", "letter"),
    [(" M", "M"), ("M ", "M"), ("A ", "A"), ("??", "U"), (" D", "D"),
     ("UU", "C"), ("AA", "C"), ("DD", "C")],
)
def test_status_letter_normalises(xy: str, letter: str) -> None:
    assert opencode_module._status_letter(xy) == letter


def test_git_status_lists_changes(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "a.txt").write_text("two\n")
    (repo / "new.txt").write_text("hi\n")
    (repo / "gone.txt").unlink()
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(f"/api/opencode/git/status", params={"thread_id": thread_id}).json()

    assert body["is_repo"] is True
    assert body["files"] == [
        {"path": "a.txt", "status": "M"},
        {"path": "gone.txt", "status": "D"},
        {"path": "new.txt", "status": "U"},
    ]
```

Also: `test_git_status_from_subfolder_workspace` (repo root has `sub/`; workspace = `repo/sub`; changed `sub/a.txt` → row `a.txt`, and a change at `top.txt` outside `sub` is dropped), `test_git_status_not_a_repo` (`tmp_path/"plain"` → `is_repo is False`, `repo is None`, `files == []`), `test_git_status_filters_env_and_skip_dirs` (modified `.env`, `dist/x.js` → absent), `test_git_status_reports_rename_as_delete_and_add` (`git mv a.txt b.txt` → exactly `D a.txt` and `A b.txt`), `test_git_status_caps_entries` (monkeypatch `_MAX_STATUS_FILES` to 2 → 2 rows, `truncated is True`), `test_git_status_missing_git_reports_503` (monkeypatch `subprocess.run` to raise `FileNotFoundError`; assert 503 and `"git is not installed" in response.json()["detail"]`), `test_git_status_unknown_thread_is_404` (thread_id 9999).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_opencode.py -k "status_letter or git_status" -q`
Expected: FAIL — `AttributeError: module 'app.api.opencode' has no attribute '_status_letter'` (import the module as `import app.api.opencode as opencode_module` at the top of the test file).

- [ ] **Step 3: Implement the runner and helpers**

```python
_GIT_TIMEOUT = 5.0
_MAX_STATUS_FILES = 2000


def _run_git(workspace: Path, args: list[str]) -> subprocess.CompletedProcess[bytes]:
    cmd = ["git", "--no-pager", "--literal-pathspecs", "-C", str(workspace), *args]
    try:
        return subprocess.run(cmd, capture_output=True, timeout=_GIT_TIMEOUT)
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="git is not installed",
        ) from exc
    except subprocess.TimeoutExpired as exc:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail=f"git timed out after {_GIT_TIMEOUT:g}s",
        ) from exc
```

`_git_toplevel`: run `["rev-parse", "--show-toplevel"]`; nonzero → `None`; else `Path(stdout.decode().strip())`.

`_status_letter`: conflicts first (`XY[0] in "U" or XY[1] in "U" or XY in {"AA", "DD"}` → `"C"`), then `"D" in XY` → `"D"`, then `XY[0] == "A"` or `XY == "??"` → `"A"`/`"U"` (`"??"` → `"U"`), else `"M"`.

`_workspace_relative`: `Path(status_path)` must be relative to `repo`; `Path(repo, status_path).relative_to(workspace)` succeeding gives the workspace-relative form; `ValueError` → `None` (outside the workspace). Return with `/` separators.

Route: 404 via `get_opencode_thread is None` (same message as `workspace_listing`); `workspace = Path(str(row["workspace"])).expanduser().resolve()`; no repo → `{is_repo: False, repo: None, files: []}`; else `status --porcelain=v1 -z --no-renames --untracked-files=all`, split on `b"\0"`, each entry `data[:2].decode()` + `data[3:].decode()`, map through `_workspace_relative`, drop `None`, drop `_is_env_file` and any part in `_SKIP_DIRS` (lexical check on the workspace-relative path), cap at `_MAX_STATUS_FILES` (sorted by path first, then cap, `truncated` when the cap was hit).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd backend && uv run pytest tests/test_opencode.py -k "status_letter or git_status" -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/api/opencode.py backend/tests/test_opencode.py
git commit -m "feat(git): workspace git status endpoint"
```

---

### Task 2: Backend — diff route and the shared path guard

**Files:**
- Modify: `backend/app/api/opencode.py` (`workspace_file` guard extraction; diff route right after the status route)
- Test: `backend/tests/test_opencode.py` (right after the Task 1 tests)

**Interfaces:**
- Consumes: `_run_git`, `_git_toplevel`, `_is_env_file`, `_SKIP_DIRS`, `MAX_PREVIEW_BYTES`, `workspaces.is_allowed`, `repo` fixture from Task 1.
- Produces:
  - `_guarded_path(workspace: Path, path: str) -> tuple[str, Path]` — `(relative, resolved)`; raises 400 for absolute/`..`/skip-dir/`.env`/escape, exactly as `workspace_file` does today; `workspace_file` uses it (behaviour unchanged, all its tests must still pass).
  - `_git_diff_text(workspace: Path, rel: str, *, has_head: bool, untracked: bool) -> str`
  - `GET /api/opencode/git/diff?thread_id=&path=` → `{path: str, patch: str, truncated: bool, deleted: bool}`

- [ ] **Step 1: Write the failing tests**

```python
def test_git_diff_modified_file(client, calls, repo, monkeypatch):
    # ... monkeypatch resolve_allowed as in Task 1, thread_id = _thread_for_workspace(client, repo)
    (repo / "a.txt").write_text("two\n")
    body = client.get("/api/opencode/git/diff", params={"thread_id": thread_id, "path": "a.txt"}).json()
    assert body["deleted"] is False
    assert body["truncated"] is False
    assert "-one" in body["patch"] and "+two" in body["patch"]
```

Plus: `test_git_diff_untracked_file` (`new.txt` → `+hi` and `new file mode`), `test_git_diff_deleted_file` (`gone.txt` unlinked → `deleted is True`, `-bye`), `test_git_diff_unborn_head` (fresh `git init` + `a.txt` staged → `+one`, not a 500), `test_git_diff_binary_file` (write `b"\x00\x01"` → `"Binary files"` in the patch), `test_git_diff_from_subfolder_workspace` (patch non-empty and mentions `a.txt`), `test_git_diff_missing_git_reports_503` (monkeypatch `subprocess.run` to raise `FileNotFoundError`), `test_git_diff_rejects_env_and_escapes` (`.env` → 400, `../x` → 400, `dist/x` → 400, unknown thread → 404), `test_git_diff_truncates_large_patch` (monkeypatch `app.api.opencode.MAX_PREVIEW_BYTES` to 40 → `truncated is True` and `len(patch) <= 40`).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_opencode.py -k git_diff -q`
Expected: FAIL with 404/`Not Found` (route missing).

- [ ] **Step 3: Extract the guard and implement the route**

`_guarded_path` is the current body of `workspace_file` from `relative = path.strip()` through the `resolved_parts` skip-dir check (`api/opencode.py:443-483`), returning `(relative, candidate)`; `workspace_file` then keeps its directory, existence, size and read steps unchanged.

`_git_diff_text`:
- `untracked` or `not has_head` → `["diff", "--no-index", "--", "/dev/null", rel]`; result codes 0 and 1 are success, anything else → 500 with the stderr tail.
- otherwise `["diff", "HEAD", "--", rel]`; nonzero → 500 with stderr tail (trim to 500 chars).
- `bytes.decode("utf-8", errors="replace")`.

Route: resolve thread row (404), `workspace`, `repo_root = _git_toplevel(workspace)`; `repo_root is None` → 400 `"not a git repository"`. `rel, resolved = _guarded_path(workspace, path)`; `deleted = not resolved.is_file()`; `has_head = _run_git(workspace, ["rev-parse", "--verify", "HEAD"]).returncode == 0`; `untracked = _run_git(workspace, ["ls-files", "--error-unmatch", "--", rel]).returncode != 0`; patch = `_git_diff_text(...)`; cap at `MAX_PREVIEW_BYTES` (`patch[:MAX_PREVIEW_BYTES]`, `truncated=True`).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd backend && uv run pytest tests/test_opencode.py -q`
Expected: PASS — every pre-existing `workspace_file` test still passes.

- [ ] **Step 5: Commit**

```bash
git add backend/app/api/opencode.py backend/tests/test_opencode.py
git commit -m "feat(git): per-file diff endpoint"
```

---

### Task 3: Frontend API client

**Files:**
- Modify: `frontend/src/api/opencode.ts` (after `readWorkspaceFile`)
- Test: `frontend/src/api/opencode.test.ts`

**Interfaces:**
- Consumes: `getJSON` from `./client`.
- Produces:

```ts
export type GitLetter = 'M' | 'A' | 'D' | 'U' | 'C'
export interface GitChangedFile { path: string; status: GitLetter }
export interface GitStatus {
  workspace: string
  repo: string | null
  is_repo: boolean
  files: GitChangedFile[]
  truncated: boolean
}
export interface GitDiff {
  path: string
  patch: string
  truncated: boolean
  deleted: boolean
}
export function gitStatus(threadId: number): Promise<GitStatus>
export function gitDiff(threadId: number, path: string): Promise<GitDiff>
```

`gitStatus` → `/api/opencode/git/status?thread_id=${threadId}`; `gitDiff` builds `URLSearchParams({thread_id: String(threadId), path})` like `readWorkspaceFile`.

- [ ] **Step 1: Write the failing tests** in `frontend/src/api/opencode.test.ts`, following its existing fetch-mock style: one test asserts the status URL and parsed body, one asserts the diff URL encodes a path with a space (`"a b.txt"` → `path=a+b.txt`), and one asserts a 404 rejects with `ApiError`.
- [ ] **Step 2: Run to verify failure** — `cd frontend && npx vitest run src/api/opencode.test.ts` → FAIL (not exported).
- [ ] **Step 3: Implement the types and two functions.**
- [ ] **Step 4: Run to verify pass** — same command.
- [ ] **Step 5: Commit**

```bash
git add frontend/src/api/opencode.ts frontend/src/api/opencode.test.ts
git commit -m "feat(git): frontend git status and diff client"
```

---

### Task 4: Theme tokens for add / remove tint

**Files:**
- Modify: `frontend/src/index.css` (three `:root` blocks), `frontend/src/lib/themeContrast.test.ts`

**Interfaces:**
- Produces tokens `--diff-add`, `--diff-add-soft`, `--diff-del`, `--diff-del-soft` in all three themes; `TOKENS` and `PAIRS` in the contrast test gain them.

- [ ] **Step 1: Extend `themeContrast.test.ts`** — add the four names to `TOKENS` and the pairs `['diff-add', 'diff-add-soft']`, `['diff-del', 'diff-del-soft']`, `['diff-add', 'bg']`, `['diff-del', 'bg']`.
- [ ] **Step 2: Run to verify failure** — `cd frontend && npx vitest run src/lib/themeContrast.test.ts` → FAIL (tokens missing).
- [ ] **Step 3: Add the tokens** — light: add `#2f6b3f` / `#e6f0e4`, del `#a33a2a` / `#f6e4e0`; `dark-warm`: add `#8fbf7a` / `#223021`, del `#e07a6a` / `#3a201c`; `dark-neutral`: add `#8fbf7a` / `#1f2a1f`, del `#e07a6a` / `#3a201c`.
- [ ] **Step 4: Run to verify pass** — same command.
- [ ] **Step 5: Commit**

```bash
git add frontend/src/index.css frontend/src/lib/themeContrast.test.ts
git commit -m "feat(theme): add diff add/remove tokens"
```

---

### Task 5: Patch parser and DiffView

**Files:**
- Create: `frontend/src/lib/diff.ts`, `frontend/src/lib/diff.test.ts`, `frontend/src/components/DiffView.tsx`, `frontend/src/components/DiffView.test.tsx`

**Interfaces:**
- Consumes: `parsePatch` from `../lib/diff`; React.
- Produces:

```ts
export type DiffKind = 'meta' | 'hunk' | 'add' | 'del' | 'context' | 'note'
export interface DiffLine { kind: DiffKind; text: string }
export function parsePatch(patch: string): DiffLine[]
// DiffView props
interface DiffViewProps {
  path: string
  patch: string | null
  loading?: boolean
  error?: string | null
  truncated?: boolean
  deleted?: boolean
  canShowFile?: boolean
  onShowFile?: () => void
  onRetry?: () => void
}
```

`parsePatch` rules: `diff --git `, `index `, `--- `, `+++ ` lines are dropped; `new file mode `, `deleted file mode `, `old mode `, `new mode ` → `meta`; `@@` → `hunk`; `\ ` → `note`; `+` → `add`; `-` → `del`; a leading space or an empty line → `context`; anything else → `meta`.

- [ ] **Step 1: Write `lib/diff.test.ts`** — one test per kind plus `parsePatch('')` → `[]` and a real patch from the fixture string:
  `"diff --git a/a.txt b/a.txt\nindex 1..2 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n\\ No newline at end of file\n"` → `[{hunk,'@@ -1 +1 @@'},{del,'-one'},{add,'+two'},{note,'\\ No newline at end of file'}]`.
- [ ] **Step 2: Run to verify failure** — `cd frontend && npx vitest run src/lib/diff.test.ts`.
- [ ] **Step 3: Implement `parsePatch`.**
- [ ] **Step 4: Write `DiffView.test.tsx`** — the header shows the path and `aria-label="Diff of <path>"` on the region; add and remove rows carry `data-kind`; `"No textual changes"` for a patch made only of meta lines; the binary line renders as text; a truncation notice appears when `truncated`; the `File` button is hidden when `canShowFile` is false and fires `onShowFile` on click; an error shows its message and a Retry button.
- [ ] **Step 5: Implement `DiffView`** — header reuses `--edge`/`--ink`/`--ink-faint`; rows are `whitespace-pre` with `--diff-add-soft` / `--diff-del-soft`, gutter `--diff-add` / `--diff-del`, context `--ink`; horizontal scroll container `data-testid="diff-scroll"`.
- [ ] **Step 6: Run to verify pass** — `npx vitest run src/lib/diff.test.ts src/components/DiffView.test.tsx`.
- [ ] **Step 7: Commit**

```bash
git add frontend/src/lib/diff.ts frontend/src/lib/diff.test.ts frontend/src/components/DiffView.tsx frontend/src/components/DiffView.test.tsx
git commit -m "feat(git): diff parser and view"
```

---

### Task 6: Changes list and CodePane wiring

**Files:**
- Create: `frontend/src/components/ChangesList.tsx`, `frontend/src/components/ChangesList.test.tsx`
- Modify: `frontend/src/components/CodePane.tsx`, `frontend/src/components/CodePane.test.tsx`

**Interfaces:**
- Consumes: `gitStatus`, `gitDiff`, `GitStatus`, `GitChangedFile` from `../api/opencode`; `DiffView`; `parsePatch` internals are DiffView's business.
- Produces:

```ts
// ChangesList
interface ChangesListProps {
  files: GitChangedFile[]
  activePath: string | null
  error: string | null
  loading: boolean
  onOpen: (path: string) => void
}
```

`CodePane` local state: `sidebar: 'files' | 'changes'` (default `'files'`), `modes: Record<string, 'file' | 'diff'>`, `git: GitStatus | null`, `gitError: string | null`, `gitKey: number`, `diff: {path: string; value: GitDiff} | null`, `diffLoading`, `diffError`, `diffKey`; refs `diffPaths: Set<string>` (surviving diff tabs).

- [ ] **Step 1: Write `ChangesList.test.tsx`** — renders one row per file with the letter and the path, `aria-current` on `activePath`, calls `onOpen('a.txt')` on click, shows "Working tree clean" for `[]`, shows the error with `role="alert"`, and shows "Loading…" while `loading`.
- [ ] **Step 2: Implement `ChangesList`; run its test.**
- [ ] **Step 3: Write the failing `CodePane` tests** — extend the existing `vi.mock('../api/opencode')` with `gitStatus: vi.fn()` and `gitDiff: vi.fn()`; in `beforeEach` resolve `gitStatus` to `{workspace:'/ws', repo:'/ws', is_repo:true, files:[{path:'a.py',status:'M'}], truncated:false}` and `gitDiff` to `{path:'a.py', patch:'@@ -1 +1 @@\n-x\n+y\n', truncated:false, deleted:false}`. New tests:
  - `git button opens the changes list` — click `Git changes` → `screen.findByRole('button', {name: /a\.py/})` with `aria-current` absent; `onExpandTree` called.
  - `changes row opens a diff tab` — click the row → `gitDiff` called with `(1, 'a.py')`, `-x`/`+y` visible.
  - `file toggle shows the plain file` — from the diff, click `File` → `readWorkspaceFile` called, `print(1)` visible.
  - `refresh keeps a deleted diff tab` — status returns `{path:'a.py',status:'D'}`, `gitDiff` `deleted:true`; open from Changes; mock listing to drop `a.py`; click `Refresh files`; expect the `a.py` tab still present and the deletion patch visible.
  - `hides the git button outside a repo` — `is_repo:false` → `queryByRole('button', {name:'Git changes'})` is null.
  - `shows a git error in the changes list` — `gitStatus` rejects → click `Git changes` → alert text visible.
- [ ] **Step 4: Run to verify failure** — `cd frontend && npx vitest run src/components/CodePane.test.tsx` → FAIL.
- [ ] **Step 5: Wire `CodePane`** — fetch status in an effect keyed `[threadId, gitKey]` (`setSidebar`/`refresh` bump `gitKey`; thread change clears `modes`, `diffPaths`, `git`, `gitError`); header gains the `⎇ N` button before `Files` (hidden when `git?.is_repo === false`, `aria-label="Git changes"`, count = `git.files.length`, no count when 0); sidebar header gains `Changes | Files` buttons (`aria-pressed`); `Files` keeps filter + tree; `Changes` renders `ChangesList`; `openDiff(path)` sets `modes[path]='diff'`, adds to `diffPaths`, opens the tab; `openPath` sets `'file'`; the listing effect passes `new Set([...requestedPaths.current, ...diffPaths.current])` as `keep`; a diff effect keyed `[threadId, active, mode, diffKey]` fetches `gitDiff` when `active !== null && mode === 'diff'`; the viewer renders `DiffView` in diff mode with `canShowFile={!deleted}` and `onShowFile` switching to `'file'`, otherwise the existing `FileViewer`. `refresh()` bumps `listingKey`, `fileKey`, `gitKey`, `diffKey`. `FileViewer` is left unchanged: `DiffView` carries its own header, so the deleted-file case never needs a file.
- [ ] **Step 6: Run the full frontend suite** — `cd frontend && npx vitest run` → PASS (the existing `drops a tab when the file disappears on refresh` test is unchanged because it opens a file tab, not a diff).
- [ ] **Step 7: Commit**

```bash
git add frontend/src/components/ChangesList.tsx frontend/src/components/ChangesList.test.tsx frontend/src/components/CodePane.tsx frontend/src/components/CodePane.test.tsx
git commit -m "feat(editor): git changes list and diff tabs"
```

---

### Task 7: Documentation and full check

**Files:**
- Modify: `README.md` (Code pane bullet)

**Interfaces:** none.

- [ ] **Step 1: Extend the README Code pane bullet** — append: "A `⎇` button lists the workspace's git changes and opens a unified diff per file against `HEAD` (read-only; no staging)."
- [ ] **Step 2: Run every check**

```bash
cd backend && uv run pytest -q && uv run ruff check .
cd ../frontend && npm test && npm run build
```
Expected: all pass; `npm run build` emits no type errors.

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: git status in the editor pane"
```
