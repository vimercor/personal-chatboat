# Perf Audit Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the verified causes of the app feeling slow during streaming and at load.

**Architecture:** Memoize the heavy leaf renderers (`MessageRow`, `CodeBlock`), stop per-token layout/state churn in `useConversationMap` and `useConversationSearch`, and code-split the code pane so CodeMirror/language packs are not in the initial bundle.

**Tech Stack:** React 19 + TypeScript + Vite + Vitest/Testing Library; no new dependencies.

**Spec:** Verified audit findings (recorded below); the audit's false positives are explicitly out of scope.

## Verified Findings (evidence)

1. **No `React.memo` anywhere; `CodeBlock` highlights every render.**
   `grep -rn "memo(" frontend/src` returns nothing. `CodeBlock.tsx:125-128` calls
   `highlightCode(code, language)` directly in render and `applyMarksToHtml(...)`
   in JSX. `MessageRow.tsx:349-399` renders `ReactMarkdown` inline. `App` owns
   `useChat` state, so every streaming token re-renders `App` → `ChatView` →
   every `MessageRow` (re-parsing markdown for all history) and every `CodeBlock`
   (re-highlighting every settled code block).
2. **`useConversationMap` layout thrash per token.**
   `useConversationMap.ts:47-60` recomputes `buildTurns(messages)` and `contentKey`
   (over all messages) whenever `messages` changes; the effect at lines 94-99
   removes/re-adds the scroll listener and runs `computeActive()` →
   `measureTurnRows` → `querySelectorAll('[data-message-id]')` +
   `getBoundingClientRect()` per turn row on every token.
3. **Search recompute per token while open.**
   `useConversationSearch.ts:31` `useMemo(findMatches, [messages, query])`;
   `findMatches` (`conversationSearch.ts:20-32`) calls
   `countMarkdownOccurrences` (full markdown parse) per assistant message, so an
   open search during streaming re-parses all messages per token.
4. **1.5 MB single JS chunk, zero code splitting.** `frontend/dist/assets/index-*.js`
   is 1.5 MB; `grep -rn 'lazy(\|import(' frontend/src` returns nothing. CodeMirror
   + 13 language packs + `@codemirror/merge` + highlight.js + react-markdown/unified
   are eagerly in the main chunk even though the code pane opens on demand.
   (`VITE_AUI_CHAT=false` build tree-shakes AuiChatView — verified by searching
   `aui-above-composer-cards`/`ThreadPrimitive` in dist: absent.)

Out of scope (verified false or not worth risk): audit D001 `markup.tsx` (file does
not exist), D002 `codeDownload.ts` (used by CodeBlock), D003 `setup_router` (used by
first-run wizard in `main.py`), D005 `useSkipFirstRender` (only one `previousRef`
exists, in ConversationMap), D004 full ChatView/AuiChatView merge (already share
hooks/components; duplicate wiring ~50 lines), D007 mutable message array (not
profiled).

## Global Constraints

- No new dependencies; no package.json/lockfile changes.
- Colors only CSS variables (`frontend/src/lib/noRawColors.test.ts` green).
- Both `VITE_AUI_CHAT` off and `VITE_AUI_CHAT=true` paths keep working.
- Never delete existing test coverage; rewrite only for a new contract.
- Do not push or merge without explicit user confirmation; commit on
  `feat/perf-audit-fixes`.
- Full frontend verification: `cd frontend && npx vitest run && VITE_AUI_CHAT=true npx vitest run && npx tsc --noEmit && npm run build`.

## Review Focus

- Memoized `MessageRow`/`CodeBlock` must still update for search highlight changes
  (`searchQuery`, `searchMatch`, `searchActiveOccurrence`), streaming status,
  edit/redo affordances and theme/font changes; a missed prop update shows stale
  text or stale marks.
- `ChatView`/`AuiChatView` passing stable callbacks must keep fork/edit/delete/redo
  targeting the correct message id (no stale-closure id).
- Conversation map must still update the active turn when a new user message
  arrives, on scroll, and after streaming finishes; coalescing must not drop the
  final measurement.
- Open search must still show correct hits/count immediately after typing and
  after a run finishes (debounce must flush, not lose results).
- Lazy code pane must keep opening/closing, resizing, file open from ChangesList
  and tests working; Suspense fallback must not flash-block the whole app.

---

### Task 1: Memoize MessageRow and CodeBlock

**Files:**
- Modify: `frontend/src/components/CodeBlock.tsx`, `frontend/src/components/MessageRow.tsx`
- Modify: `frontend/src/components/ChatView.tsx` (+ `frontend/src/spike/AuiChatView.tsx` if props shape changes)
- Tests: `frontend/src/components/CodeBlock.test.tsx`, `frontend/src/components/MessageRow.test.tsx`, `frontend/src/components/ChatView.test.tsx`

**Interfaces:**
- `CodeBlock` memoizes `highlightCode(code, language)` and the marked HTML on
  `[code, language, deferHighlight, search marks]`; exports component as before.
- `MessageRow` wrapped in `React.memo`; custom comparator compares `message` by
  reference, `searchMatch`, `searchQuery`, `searchActiveOccurrence`,
  `agentName`, `editWarning`, `canRedo/canEdit/canFork/canContinue`, plus
  handler presence; callbacks passed by `ChatView` become stable (message-scoped
  handlers take the message id or are memoized per row).

- [ ] **Step 1: Write failing tests**
  - CodeBlock: render, spy on `highlightCode` (or measure), rerender with same
    code and changed sibling props — highlight is not recomputed; streaming
    (`deferHighlight`) renders plain then highlights when settled.
  - ChatView: render thread with 2 messages; stream a content delta on the last
    message; assert the settled earlier `MessageRow` does not re-render (spy via
    a test-visible callback or React render counter), while the streaming row
    updates; search highlight prop changes still re-render the row.
- [ ] **Step 2: Run focused tests to verify RED**
  Run: `cd frontend && npx vitest run src/components/CodeBlock.test.tsx src/components/MessageRow.test.tsx src/components/ChatView.test.tsx`
- [ ] **Step 3: Implement** memoization and stable callbacks (no behavior change).
- [ ] **Step 4: Focused tests, full frontend checks both modes.**
- [ ] **Step 5: Commit** `perf: memoize message rows and code highlighting`

---

### Task 2: Coalesce conversation map measurement

**Files:**
- Modify: `frontend/src/hooks/useConversationMap.ts`
- Tests: `frontend/src/hooks/useConversationMap.test.tsx` (create if missing; check existing tests in components/ConversationMap.test.tsx etc.)

**Interfaces:**
- `buildTurns` memo keyed on a user-turn signature (user message ids/content),
  not the full `messages` array reference; `contentKey` used only for triggering
  re-measure.
- Scroll listener bound once per ref; `computeActive` scheduled through
  `requestAnimationFrame` (coalesced; cancel on unmount); content-change effect
  does not re-bind listeners and does not force layout per token (defer while
  streaming, run after streaming ends or on turn change).

- [ ] **Step 1: Write failing tests** (fake rAF/timers, spy on
  `getBoundingClientRect` / `querySelectorAll` counts): streaming token updates
  do not trigger per-token measurement; scroll listener added once; turn
  addition and scroll still update active turn; post-stream measurement runs.
- [ ] **Step 2: RED** focused tests.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Focused + full frontend checks both modes.**
- [ ] **Step 5: Commit** `perf: coalesce conversation map measurement per frame`

---

### Task 3: Debounce in-thread search recompute while streaming

**Files:**
- Modify: `frontend/src/hooks/useConversationSearch.ts`
- Tests: `frontend/src/hooks/useConversationSearch.test.tsx`, `frontend/src/lib/conversationSearch.test.ts`

**Interfaces:**
- `useConversationSearch(scrollRef, messages, isStreaming?)` — or detect
  message status internally; only compute hits when `open && query.trim()`;
  debounce hit recomputation (~150 ms) when `messages` changes while a message
  is streaming; immediate on query/open changes and when streaming ends. Existing
  return shape unchanged; `ChatView`/`AuiChatView` pass the needed flag if a
  third argument is added.

- [ ] **Step 1: Write failing tests** (fake timers): search open, stream token →
  `findMatches` not called per delta; after debounce/stream end hits appear;
  typing query updates immediately; existing navigation tests pass.
- [ ] **Step 2: RED**.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Focused + full frontend checks both modes.**
- [ ] **Step 5: Commit** `perf: debounce in-thread search recompute while streaming`

---

### Task 4: Lazy-load the code pane / editor

**Files:**
- Modify: `frontend/src/App.tsx` (dynamic `React.lazy(() => import('./components/CodePane'))` + `Suspense` fallback)
- Tests: `frontend/src/App.test.tsx`, `frontend/src/components/CodePane.test.tsx` (adapt async loading)
- Verify: `frontend/dist/assets/` chunk sizes before/after `npm run build`.

- [ ] **Step 1: Record baseline build output** (`npm run build` sizes; 1.5 MB main chunk).
- [ ] **Step 2: Make pane load lazily** behind Suspense with a lightweight
  fallback (loading text, CSS vars), ensuring ChatView/a11y unaffected when pane
  closed.
- [ ] **Step 3: Tests** — existing CodePane opening/closing tests pass with lazy
  loading; add assertion that the code pane module is dynamically imported /
  fallback shown while loading if practical.
- [ ] **Step 4: Full frontend checks both modes + build; report chunk sizes
  before/after** (target: CodeMirror language packs out of the entry chunk).
- [ ] **Step 5: Commit** `perf: lazy-load the code pane editor`

---

### Task 5: Verification and handoff

- [ ] Full frontend both modes, tsc, build; backend `pytest -q` unchanged.
- [ ] Whole-branch review, fix findings, restart dev backend/frontend if needed.
- [ ] Report gains (build sizes, test counts) and wait for explicit merge approval.
