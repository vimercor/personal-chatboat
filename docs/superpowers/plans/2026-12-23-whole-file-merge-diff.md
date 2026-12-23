# Whole-File Merge Diff Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Compare whole files in the diff view so line numbers are real, gaps collapse, and every text patch (multi-hunk, mode change, rename) renders as one CodeMirror merge view.

**Architecture:** `GET /git/diff` gains the `HEAD` text and the worktree text for the one path it already resolves; the frontend feeds both to a single `unifiedMergeView`. The patch stays as the fallback for binary, too-large and truncated files, and `buildSides` is deleted.

**Tech Stack:** FastAPI + pytest (backend), React 19 + Vite + vitest/jsdom, `@codemirror/merge` 6.13.

**Spec:** `docs/superpowers/specs/2026-12-23-whole-file-merge-diff-design.md`

## Global Constraints

- Read-only. No editing, no `PUT`, no three-way merge.
- Both sides go through `_guarded_path()` and obey `MAX_PREVIEW_BYTES` (512 KiB) and `BINARY_SNIFF_BYTES`, like `workspace_file` already does.
- Never `git add -A` or `git add .`; list explicit paths.
- Backend commands run from `backend/`: `python -m pytest tests/test_opencode.py -q`, `ruff check app tests`.
- Frontend commands run from `frontend/`: `npx vitest run <paths>`, `npx tsc -b`.
- Colours stay `var(--token)` only; `noRawColors.test.ts` guards it.
- The response stays backward compatible: `path`, `patch`, `truncated`, `deleted` keep their names and meanings.

## Review Focus

1. **A file whose worktree text equals its `HEAD` text** (touched then reverted). Expect no merge view claiming changes; the patch already has no hunks, so rows show "No textual changes". → Task 3.
2. **A file over 512 KiB on either side.** Expect `sides_truncated: true`, both sides null, and the row fallback — never a half-file comparison. → Task 1.
3. **A binary file with a NUL in the first bytes.** Expect `binary: true`, both sides null, rows. → Task 1.
4. **A deleted file.** Expect `head` present, `worktree: null`, rows (not an empty-document merge). → Tasks 1, 3.
5. **A path that escapes the workspace or is `.env`.** Expect the same refusal as today, now on the new reads too. → Task 1.

---

### Task 1: Backend returns both sides of one file

**Files:**
- Modify: `backend/app/api/opencode.py` (`git_diff`, ~line 625)
- Test: `backend/tests/test_opencode.py` (next to the existing `test_git_diff_*` cases, ~line 2053)

**Interfaces:**
- Consumes: `_guarded_path(workspace, path) -> (rel, resolved)`, `_run_git(cwd, args)`, `_git_toplevel`, `MAX_PREVIEW_BYTES`, `BINARY_SNIFF_BYTES`, `_is_env_file`, and the route's existing `in_head` / `deleted` locals.
- Produces: the same JSON plus `head: str | null`, `worktree: str | null`, `binary: bool`, `sides_truncated: bool`. Task 2 types these; Task 3 renders them.

Rules: `head` is `git show HEAD:<rel>` decoded UTF-8 only when `in_head`; `worktree` is the guarded file's decoded text only when `not deleted`. Either side that is over `MAX_PREVIEW_BYTES`, or has a NUL in its first `BINARY_SNIFF_BYTES`, or fails UTF-8 decoding, sets its own value `null` and the matching flag (`sides_truncated` / `binary`), and when one side is null the *other* is nulled too — a half-file comparison must be impossible.

- [ ] **Step 1: Write the failing tests**

```python
def test_git_diff_returns_both_sides(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "a.txt").write_text("two\n")
    thread_id = _thread_for_workspace(client, repo)
    body = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "a.txt"}
    ).json()
    assert body["head"] == "one\n"
    assert body["worktree"] == "two\n"
    assert body["binary"] is False
    assert body["sides_truncated"] is False

def test_git_diff_deleted_file_has_no_worktree(client, calls, repo, monkeypatch) -> None:
    # ...same setup, unlink gone.txt, GET it...
    assert body["head"] == "bye\n"
    assert body["worktree"] is None

def test_git_diff_binary_file_nulls_both_sides(client, calls, repo, monkeypatch) -> None:
    # write b"\x00\x01" to blob.bin, GET it
    assert body["binary"] is True
    assert body["head"] is None and body["worktree"] is None

def test_git_diff_oversized_file_nulls_both_sides(client, calls, repo, monkeypatch) -> None:
    # write "x" * (MAX_PREVIEW_BYTES + 1) to big.txt, GET it
    assert body["sides_truncated"] is True
    assert body["head"] is None and body["worktree"] is None

def test_git_diff_still_refuses_env_files(client, calls, repo, monkeypatch) -> None:
    # create .env, GET path=".env" -> 400 or 404, and "sides" never read
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && python -m pytest tests/test_opencode.py -k git_diff -q`
Expected: FAIL — `KeyError: 'head'`.

- [ ] **Step 3: Implement the two reads in `git_diff`**

Add one helper next to `_git_diff_text`, e.g. `_sides_text(repo, workspace, rel, resolved, in_head, deleted) -> tuple[str | None, str | None, bool, bool]`, returning `(head, worktree, binary, sides_truncated)`; call `git show HEAD:<rel>` through `_run_git` with the `--` separator, read the worktree bytes as `workspace_file` does, and add the four keys to the response dict.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && python -m pytest tests/test_opencode.py -q` then `ruff check app tests`
Expected: all pass, ruff clean.

- [ ] **Step 5: Commit**

```bash
git add backend/app/api/opencode.py backend/tests/test_opencode.py
git commit -m "feat(git): return both sides of a changed file"
```

---

### Task 2: Client types carry the sides

**Files:**
- Modify: `frontend/src/api/opencode.ts` (`GitDiff`, ~line 214)
- Test: `frontend/src/api/opencode.test.ts`

**Interfaces:**
- Consumes: the four backend keys from Task 1.
- Produces: `GitDiff` gains `head: string | null`, `worktree: string | null`, `binary: boolean`, `sides_truncated: boolean`. Task 3 reads them.

- [ ] **Step 1: Write the failing test**

```ts
it('passes both diff sides through and keeps them nullable', async () => {
  const body = { path: 'a.txt', patch: '+two', truncated: false, deleted: false,
    head: 'one\n', worktree: 'two\n', binary: false, sides_truncated: false }
  // stub the fetch the way the other tests in this file do
  await expect(gitDiff(1, 'a.txt')).resolves.toMatchObject({ head: 'one\n', worktree: 'two\n' })
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd frontend && npx vitest run src/api/opencode.test.ts`
Expected: FAIL — the type rejects `head`, or the assertion fails.

- [ ] **Step 3: Add the fields to `GitDiff`**

Four fields, `string | null` / `boolean`, documented in the interface's existing style.

- [ ] **Step 4: Run it to verify it passes**

Run: `cd frontend && npx vitest run src/api/opencode.test.ts && npx tsc -b`
Expected: PASS, typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/api/opencode.ts frontend/src/api/opencode.test.ts
git commit -m "feat(api): type both sides of a file diff"
```

---

### Task 3: One merge view over whole files

**Files:**
- Modify: `frontend/src/components/DiffView.tsx`
- Modify: `frontend/src/components/DiffView.test.tsx`
- Delete: `frontend/src/lib/diff.sides.test.ts`
- Modify: `frontend/src/lib/diff.ts` (remove `buildSides` and its helpers `HUNK_HEADER`, `lineText`)
- Modify: `frontend/src/components/CodePane.tsx` (pass the new `GitDiff` fields down)

**Interfaces:**
- Consumes: `GitDiff.head/worktree/binary/sides_truncated` (Task 2), `cmTheme`/`cmHighlight`/`languageForPath`, `parsePatch`.
- Produces: `DiffViewProps` gains `head?: string | null`, `worktree?: string | null`, `binary?: boolean`, `sidesTruncated?: boolean`. Rule: `MergeBody` when `patch !== null && !truncated && !binary && !sidesTruncated && head != null && worktree != null`; otherwise `DiffBody`.

- [ ] **Step 1: Write the failing tests**

```tsx
const head = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'
const worktree = head.replace('line 2', 'line two')

it('renders the whole file in one merge view', () => {
  const { container } = render(
    <DiffView path="a.txt" patch={patch} head={head} worktree={worktree} />,
  )
  const content = container.querySelector('.cm-content')!
  expect(EditorView.findFromDOM(content)!.state.doc.lines).toBe(12)
})

it('falls back to rows when a side is missing', () => {
  const { container } = render(
    <DiffView path="a.txt" patch={patch} head={null} worktree={worktree} />,
  )
  expect(container.querySelector('.cm-editor')).toBeNull()
  expect(container.querySelector('[data-kind="add"]')).not.toBeNull()
})

it('falls back to rows for binary or oversized sides', () => {
  const { container, rerender } = render(
    <DiffView path="a.txt" patch={patch} binary head={null} worktree={null} />,
  )
  expect(container.querySelector('.cm-editor')).toBeNull()
  rerender(
    <DiffView path="a.txt" patch={patch} sidesTruncated head={null} worktree={null} />,
  )
  expect(container.querySelector('.cm-editor')).toBeNull()
})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd frontend && npx vitest run src/components/DiffView.test.tsx`
Expected: FAIL — no `.cm-content` in the diff, and the prop types do not exist.

- [ ] **Step 3: Implement `MergeBody` over `{ path, head, worktree }`, delete `buildSides`**

`MergeBody` mounts one `EditorView` on `worktree` with `unifiedMergeView({ original: head, mergeControls: false, gutter: true, highlightChanges: true, allowInlineDiffs: true, collapseUnchanged: { margin: 3, minSize: 4 } })`, plus the read-only extensions already used there. Replace the `useMemo` sides rule with the prop rule above. In `CodePane`, pass `diff.head`, `diff.worktree`, `diff.binary`, `diff.sides_truncated` from the loaded `GitDiff`. Delete `frontend/src/lib/diff.sides.test.ts`, `buildSides`, `HUNK_HEADER` and `lineText`.

- [ ] **Step 4: Run the full suite, typecheck and build**

Run: `cd frontend && npx vitest run && npx tsc -b && npm run build`
Expected: every test passes at the new total (503 minus the 4 deleted `buildSides` tests, plus 3 new), typecheck and build clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/DiffView.tsx frontend/src/components/DiffView.test.tsx frontend/src/components/CodePane.tsx frontend/src/lib/diff.ts frontend/src/lib/diff.sides.test.ts
git commit -m "feat(editor): compare whole files in the merge view"
```

---

## Self-Review

- **Spec coverage:** backend sides (Task 1), typing (Task 2), single merge view + collapse + inline diffs (Task 3), fallbacks binary/too-large/truncated/missing (Task 3), `buildSides` removal (Task 3). Editing stays out by the spec.
- **Not planned:** the "too large to compare" notice wording — the row fallback already prints the truncation banner; a dedicated message is deferred.
- **Names used consistently:** `head`, `worktree`, `binary`, `sides_truncated` (wire) → `head`, `worktree`, `binary`, `sidesTruncated` (props) → `MergeBody({ path, head, worktree })`.
- **Proportion:** three tasks, one commit each; the only new abstraction is one backend helper.
