# CodeMirror 6 Viewer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Render the editor pane's single-file view and unified diff with CodeMirror 6, read-only, with every wire format, prop and header control unchanged.

**Architecture:** One new `CodeMirrorView` component owns the `EditorView` and its extensions; `FileViewer` delegates to it. `DiffView` gets a second, CM6-backed body (`unifiedMergeView`) fed by two documents reconstructed from the existing patch, and keeps today's row renderer as the fallback for patches that cannot be reconstructed. Theming is a single module of `var(--token)` rules; no colour literals, no `basicSetup`.

**Tech Stack:** React 19, Vite 7, TypeScript 5.9, vitest 3 + jsdom, `@codemirror/*` 6.

**Spec:** `docs/superpowers/specs/2026-12-22-codemirror6-viewer-design.md`

## Global Constraints

- Read-only only. No editing, no save, no backend change.
- Every colour is a `var(--…)` token. `frontend/src/lib/noRawColors.test.ts` scans all non-test `.ts`/`.tsx` under `src` for `#hex` / `rgb(` and must stay green.
- Do not import `codemirror`'s `basicSetup`, and do not import `@codemirror/theme-one-dark`.
- Never `git add -A` or `git add .` — always list explicit paths in `git add` and `git commit`.
- Node/npm commands run from `frontend/`: `npx vitest run <paths>`, `npm run build`.
- Work on a branch: `git switch -c feat/cm6-viewer` before Task 1.
- Largest possible file is `MAX_PREVIEW_BYTES = 512 KiB` (`backend/app/api/opencode.py:54`); larger files never reach the viewer.

## Review Focus

These are the inputs the spec implies but no single task's happy-path test covers. Each gets a test in the task named beside it.

1. **A file that ends without a trailing newline, or is empty.** Expect the same number of `.cm-line`s as today's `splitLines` (a single trailing `\n` adds no line; `''` is one line). → Task 4.
2. **A patch whose last hunk is cut off by the 512 KiB truncation.** Expect today's row renderer, not a half-reconstructed merge view. → Task 5.
3. **A patch with `\ No newline at end of file` notes and CRLF line endings.** Expect reconstruction to ignore the note row and keep `\r` inside lines rather than splitting. → Task 2.
4. **An extension we do not support (`out.something`, `Makefile`) or `Dockerfile`.** Expect no language extension and no crash; `Dockerfile` gets the shell mode. → Task 3.
5. **An anchor line out of range (`line={9}` on a 2-line file).** Expect no anchor decoration and no exception. → Task 4.

---

### Task 1: jsdom geometry stub for CM6

**Files:**
- Create: `frontend/vitest.setup.ts`
- Create: `frontend/src/test/jsdomRange.test.ts`
- Modify: `frontend/vite.config.ts` (add `setupFiles` to the `test` block)

**Interfaces:**
- Consumes: nothing.
- Produces: a global test setup that makes `Range#getClientRects` and `Range#getBoundingClientRect` exist for every test file. Later tasks rely on mounting a real `EditorView` in jsdom without an unhandled `TypeError`.

- [ ] **Step 1: Write the failing test**

```ts
// frontend/src/test/jsdomRange.test.ts
import { expect, it } from 'vitest'

it('gives jsdom Range the geometry methods CodeMirror measures with', () => {
  const range = document.createRange()
  expect(typeof range.getClientRects).toBe('function')
  expect(range.getClientRects()).toEqual([])
  expect(range.getBoundingClientRect().width).toBe(0)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/test/jsdomRange.test.ts`
Expected: FAIL — `typeof range.getClientRects` is `"undefined"`.

- [ ] **Step 3: Implement the setup file and wire it in**

`frontend/vitest.setup.ts`: assign both methods on `Range.prototype` (returning `[] as unknown as DOMRectList` and `new DOMRect(0, 0, 0, 0)`). `frontend/vite.config.ts`: `test: { environment: 'jsdom', setupFiles: ['./vitest.setup.ts'] }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && npx vitest run src/test/jsdomRange.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/vitest.setup.ts frontend/src/test/jsdomRange.test.ts frontend/vite.config.ts
git commit -m "test: stub jsdom Range geometry for CodeMirror"
```

---

### Task 2: Reconstruct both sides of a patch

**Files:**
- Modify: `frontend/src/lib/diff.ts`
- Test: `frontend/src/lib/diff.sides.test.ts`

**Interfaces:**
- Consumes: `parsePatch(patch): DiffLine[]` (already in `lib/diff.ts`; rows carry `kind: 'meta' | 'hunk' | 'add' | 'del' | 'context' | 'note'` and `text`).
- Produces: `export function buildSides(patch: string): { original: string; current: string } | null` — the two document windows a merge view compares. `null` means "cannot reconstruct"; callers then use the row renderer. Task 5 calls it.

Behaviour to encode: rows of kind `note` are dropped; `meta` rows and `hunk` headers are not part of either side; per hunk, the header's `-a,b +c,d` counts must equal the number of `del`+`context` and `add`+`context` rows that follow it, otherwise `null` (this is how a truncated patch is detected); no hunk at all → `null`.

- [ ] **Step 1: Write the failing tests**

```ts
// frontend/src/lib/diff.sides.test.ts
import { expect, it } from 'vitest'
import { buildSides } from './diff'

const SIMPLE =
  'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n'

it('rebuilds both sides of a simple hunk', () => {
  expect(buildSides(SIMPLE)).toEqual({ original: 'one\ntwo', current: 'one\nTWO' })
})

it('returns null when the patch has no hunk', () => {
  expect(buildSides('diff --git a/x.png b/x.png\nBinary files a/x.png and b/x.png differ\n')).toBeNull()
})

it('returns null when a hunk is short of its declared counts', () => {
  expect(buildSides('@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n')).toBeNull()
})

it('ignores no-newline notes and keeps carriage returns', () => {
  const patch = '@@ -1 +1 @@\r\n-a\r\n+b\r\n\\ No newline at end of file\r\n'
  expect(buildSides(patch)).toEqual({ original: 'a', current: 'b' })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd frontend && npx vitest run src/lib/diff.sides.test.ts`
Expected: FAIL — `buildSides` is not exported.

- [ ] **Step 3: Implement `buildSides(patch: string): { original: string; current: string } | null` in `frontend/src/lib/diff.ts`**

Parse the `@@ -a,b +c,d @@` header with a regex, then walk the rows, pushing `del`/`context` text into `original` and `add`/`context` text into `current` (strip the single leading `+`/`-`/space marker; a `context` row from `parsePatch` may have lost its leading space, in which case use the text as-is). Join with `\n`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd frontend && npx vitest run src/lib/diff.sides.test.ts src/lib/diff.test.ts`
Expected: both PASS (the existing parser tests must not regress).

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/diff.ts frontend/src/lib/diff.sides.test.ts
git commit -m "feat(diff): rebuild both sides of a unified patch"
```

---

### Task 3: Language by path and token-only theme

**Files:**
- Create: `frontend/src/lib/cmLanguage.ts`
- Create: `frontend/src/lib/cmTheme.ts`
- Test: `frontend/src/lib/cmLanguage.test.ts`
- Modify: `frontend/package.json` (dependencies added by `npm install`)

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces:
  - `export function languageForPath(path: string): Extension` — `[]` for unknown paths.
  - `export const cmTheme: Extension` and `export const cmHighlight: HighlightStyle` — used by Task 4 and Task 5.

Install exactly:

```bash
cd frontend && npm install @codemirror/state@^6.7.6 @codemirror/view@^6.44.4 @codemirror/language@^6.13.1 @codemirror/merge@^6.13.0 @codemirror/legacy-modes@^6.5.5 @lezer/highlight@^1.2.5 @codemirror/lang-javascript@^6.2.5 @codemirror/lang-python@^6.2.1 @codemirror/lang-json@^6.0.2 @codemirror/lang-css@^6.3.1 @codemirror/lang-markdown@^6.5.3 @codemirror/lang-rust@^6.0.2 @codemirror/lang-sql@^6.10.0 @codemirror/lang-go@^6.0.1 @codemirror/lang-java@^6.0.3 @codemirror/lang-html@^6.4.12 @codemirror/lang-xml@^6.1.0 @codemirror/lang-yaml@^6.1.4
```

- [ ] **Step 1: Write the failing tests**

```ts
// frontend/src/lib/cmLanguage.test.ts
import { expect, it } from 'vitest'
import { languageForPath } from './cmLanguage'
import { cmHighlight } from './cmTheme'

it('maps the extensions the viewer claims', () => {
  for (const path of ['a.ts', 'a.tsx', 'a.py', 'a.json', 'a.css', 'a.md', 'a.rs', 'a.sql', 'a.go', 'a.java', 'a.html', 'a.xml', 'a.yaml']) {
    expect(languageForPath(path), path).not.toEqual([])
  }
})

it('uses the shell mode for Dockerfile and sh', () => {
  expect(languageForPath('Dockerfile')).not.toEqual([])
  expect(languageForPath('run.sh')).not.toEqual([])
})

it('returns no language for unknown extensions and dotless names', () => {
  expect(languageForPath('Makefile')).toEqual([])
  expect(languageForPath('out.something')).toEqual([])
})

it('defines syntax colours as theme variables', () => {
  const rules = (cmHighlight as unknown as { module: { getRules(): string } }).module.getRules()
  expect(rules).toContain('var(--syntax-keyword)')
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd frontend && npx vitest run src/lib/cmLanguage.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement both modules**

`cmLanguage.ts`: a `Record<string, () => Extension>` keyed by lowercase extension (`ts`, `tsx`, `js`, `jsx`, `py`, `json`, `css`, `md`, `rs`, `sql`, `go`, `java`, `html`, `xml`, `yaml`, `yml`, `sh`, `bash`), plus the `Dockerfile` name rule; reuse the `name.includes('.')` guard style of `lib/highlight.ts`. `typescript` is `javascript({ typescript: true })`; `tsx` adds `jsx: true`. Shell is `StreamLanguage.define(shell)` from `@codemirror/legacy-modes/mode/shell`.

`cmTheme.ts`: `EditorView.theme({...})` for `&`, `.cm-gutters`, `.cm-content`, `.cm-activeLineGutter`, `.cm-anchorLine`, `.cm-insertedLine`, `.cm-deletedLine`, `.cm-changedLine`, `.cm-changedText`, `.cm-deletedText`, `.cm-changedLineGutter`; colours only from `--surface`, `--sidebar`, `--ink`, `--ink-faint`, `--edge`, `--accent-soft`, `--diff-add`, `--diff-add-soft`, `--diff-del`, `--diff-del-soft`. `cmHighlight = HighlightStyle.define([...])` mapping at least `tags.keyword`, `tags.string`, `tags.number`, `tags.comment`, `tags.function(tags.variableName)`, `tags.typeName`, `tags.variableName`, `tags.standard(tags.name)`, `tags.meta` onto the matching `--syntax-*` tokens.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd frontend && npx vitest run src/lib/cmLanguage.test.ts src/lib/noRawColors.test.ts`
Expected: both PASS — `noRawColors` proves no colour literal slipped in.

- [ ] **Step 5: Commit**

```bash
git add frontend/package.json frontend/package-lock.json frontend/src/lib/cmLanguage.ts frontend/src/lib/cmTheme.ts frontend/src/lib/cmLanguage.test.ts
git commit -m "feat(editor): CodeMirror language map and token theme"
```

---

### Task 4: `CodeMirrorView` and the read-only file viewer

**Files:**
- Create: `frontend/src/components/CodeMirrorView.tsx`
- Test: `frontend/src/components/CodeMirrorView.test.tsx`
- Modify: `frontend/src/components/FileViewer.tsx`
- Modify: `frontend/src/components/FileViewer.test.tsx`
- Modify: `frontend/src/components/CodePane.test.tsx`

**Interfaces:**
- Consumes: `languageForPath(path)` and `cmTheme` / `cmHighlight` (Task 3); the jsdom stub (Task 1).
- Produces: `export function CodeMirrorView({ path, content, line }: { path: string; content: string; line?: number })` — mounts one `EditorView` in a `div` with `data-testid="file-viewer-scroll"`, syncs `content`/`path` into the state, and applies the anchor decoration. `FileViewerProps` is unchanged.

- [ ] **Step 1: Write the failing component tests**

```tsx
// frontend/src/components/CodeMirrorView.test.tsx
const docLines = (c: HTMLElement) =>
  EditorView.findFromDOM(c.querySelector('.cm-content')!)!.state.doc.lines

it('renders one CM6 line per document line', () => {
  const { container } = render(<CodeMirrorView path="a.py" content={'print(1)\nprint(2)\n'} />)
  expect(container.querySelector('.cm-editor')).not.toBeNull()
  expect(docLines(container)).toBe(2) // a single trailing newline adds no line
})

it('renders a single line for empty content', () => {
  const { container } = render(<CodeMirrorView path="a.txt" content="" />)
  expect(docLines(container)).toBe(1)
})

it('marks the anchor line and ignores an out-of-range line', () => {
  const { container, rerender } = render(<CodeMirrorView path="a.txt" content={'a\nb'} line={2} />)
  expect(container.querySelectorAll('.cm-anchorLine')).toHaveLength(1)
  rerender(<CodeMirrorView path="a.txt" content={'a\nb'} line={9} />)
  expect(container.querySelectorAll('.cm-anchorLine')).toHaveLength(0)
})

it('is read-only and not editable', () => {
  const { container } = render(<CodeMirrorView path="a.txt" content="a" />)
  expect(container.querySelector('[contenteditable="true"]')).toBeNull()
})

it('mounts once under StrictMode', () => {
  const { container } = render(<StrictMode><CodeMirrorView path="a.txt" content="a" /></StrictMode>)
  expect(container.querySelectorAll('.cm-editor')).toHaveLength(1)
})

it('replaces the document when the file changes', () => {
  const { container, rerender } = render(<CodeMirrorView path="a.txt" content="a" />)
  rerender(<CodeMirrorView path="b.txt" content={'x\ny'} />)
  expect(docLines(container)).toBe(2)
})
```

`docLines` reads the document through `EditorView.findFromDOM` rather than counting `.cm-line`, because jsdom has no layout and CM6 only renders the viewport it believes it has.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd frontend && npx vitest run src/components/CodeMirrorView.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `CodeMirrorView` and switch `FileViewer` to it**

Create the view once in `useEffect` with `[]` deps and `view.destroy()` in cleanup (StrictMode runs setup twice). On `content`/`path` change use `view.setState(EditorState.create({...}))` — a full file swap is the one case where discarding history is correct, and it means the language extension is chosen at construction, with no compartment. Extensions: `lineNumbers()`, `highlightActiveLineGutter()`, `EditorState.readOnly.of(true)`, `EditorView.editable.of(false)`, `syntaxHighlighting(cmHighlight)`, `cmTheme`, `languageForPath(path)`, the anchor `StateField`, and `EditorView.contentAttributes.of({ 'aria-label': path })`. Anchor effect: `setAnchor` + `EditorView.scrollIntoView(from, { y: 'center' })`, dispatched in the same transaction after the state is set.

In `FileViewer.tsx` delete `CodeBody`, `splitLines`, `LINE_HEIGHT_REM`, `lineHeightPx` and the `highlightCode` import; render `<CodeMirrorView path={file.path} content={file.content} line={line} />` where `CodeBody` was. Keep the header, size label, `Diff` button and every state branch untouched. The wrapper `div` keeps `data-testid="file-viewer-scroll"` and `className="flex min-h-0 flex-1 overflow-auto font-mono text-xs"` so `CodePane`'s layout and any existing testid lookup are unchanged.

- [ ] **Step 4: Update the tests that coupled to the old renderer**

In `FileViewer.test.tsx`: `line-number` count → `.cm-line` count; `line-highlight`/`data-line` → `.cm-anchorLine` presence/absence; delete the two `scrollTop` assertions (no layout in jsdom) and the `.hljs` assertion. In `CodePane.test.tsx` replace the five `.hljs` assertions with `.cm-editor` presence and `.cm-line` text where the test checks file content.

- [ ] **Step 5: Run the suite**

Run: `cd frontend && npx vitest run src/components/CodeMirrorView.test.tsx src/components/FileViewer.test.tsx src/components/CodePane.test.tsx src/lib/noRawColors.test.ts`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/components/CodeMirrorView.tsx frontend/src/components/CodeMirrorView.test.tsx frontend/src/components/FileViewer.tsx frontend/src/components/FileViewer.test.tsx frontend/src/components/CodePane.test.tsx
git commit -m "feat(editor): render files with CodeMirror 6"
```

---

### Task 5: Merge-view diff with the row renderer as fallback

**Files:**
- Modify: `frontend/src/components/DiffView.tsx`
- Modify: `frontend/src/components/DiffView.test.tsx`

**Interfaces:**
- Consumes: `buildSides(patch)` (Task 2), `cmTheme` / `cmHighlight` / `languageForPath` (Task 3).
- Produces: no new exports. `DiffViewProps` unchanged; the truncation banner, header, `File` button and `deleted` label behave as today.

Rule: `patch !== null && !truncated && buildSides(patch) !== null` → CM6 body; otherwise today's `DiffBody`.

- [ ] **Step 1: Write the failing tests**

```tsx
it('renders changed chunks in a CM6 merge view', () => {
  const { container } = render(<DiffView path="a.txt" patch={patch} />)
  expect(container.querySelector('.cm-editor')).not.toBeNull()
  expect(container.querySelector('.cm-insertedLine')?.textContent).toContain('two')
  expect(container.querySelector('.cm-deletedLine')?.textContent).toContain('one')
})

it('keeps the row renderer when the patch is truncated', () => {
  const { container } = render(<DiffView path="a.txt" patch={patch} truncated />)
  expect(container.querySelector('.cm-editor')).toBeNull()
  expect(container.querySelector('[data-kind="add"]')).not.toBeNull()
})

it('keeps the row renderer for a patch that cannot be reconstructed', () => {
  const { container } = render(<DiffView path="a.txt" patch={'@@ -1,3 +1,3 @@\n one\n'} />)
  expect(container.querySelector('.cm-editor')).toBeNull()
  expect(container.querySelector('[data-kind="hunk"]')).not.toBeNull()
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd frontend && npx vitest run src/components/DiffView.test.tsx`
Expected: FAIL — no `.cm-editor` in the rendered diff.

- [ ] **Step 3: Implement the CM6 diff body**

A small `MergeBody` component that creates an `EditorView` over `current` with `unifiedMergeView({ original, mergeControls: false, gutter: true, highlightChanges: true })`, `EditorState.readOnly.of(true)`, `EditorView.editable.of(false)`, `lineNumbers()`, `syntaxHighlighting(cmHighlight)`, `cmTheme`, language from the path, and `view.destroy()` on cleanup. Select it in `DiffView` with the rule above; leave `DiffBody` and `parsePatch` in place for the fallback. Keep the `.cm-mergeView` height/overflow rule out — unified mode scrolls in the normal editor scroller, and the wrapping element already owns the height.

- [ ] **Step 4: Run tests to verify they pass, plus the diff parser suite**

Run: `cd frontend && npx vitest run src/components/DiffView.test.tsx src/lib/diff.test.ts src/lib/diff.sides.test.ts`
Expected: all PASS.

- [ ] **Step 5: Full verification**

Run: `cd frontend && npx vitest run` then `npm run build`
Expected: whole suite PASS; `tsc -b && vite build` completes with no type errors.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/components/DiffView.tsx frontend/src/components/DiffView.test.tsx
git commit -m "feat(editor): render unified diffs with the CodeMirror merge view"
```

---

## Self-Review

- **Spec coverage:** viewer (Task 4), anchor + scroll (Task 4), diff with fallback (Tasks 2 + 5), token theme (Task 3), language map (Task 3), jsdom (Task 1), blast radius items (`FileViewer.test.tsx`, `CodePane.test.tsx`) (Task 4). Editing is excluded by the spec and by the owner's instruction.
- **Not planned:** `.cm-anchorLine` marking the gutter, and `presentableDiff`-based fidelity tests — both are optional per the spec's "left to the builder"; the `diff()` headless test was dropped in favour of asserting rendered chunks, which is what a user sees.
- **Names used consistently:** `buildSides`, `languageForPath`, `cmTheme`, `cmHighlight`, `CodeMirrorView`, `setAnchor`, `cm-anchorLine`.
