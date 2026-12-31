# assistant-ui primitives refactor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refactor the assistant-ui chat view (Thread, Message, Chain of Thought) to the documented current primitive APIs while preserving behavior and tests.

**Architecture:** `AuiChatView` keeps the external-store runtime and `projectToParts` projection. Thread scrolling moves to `ThreadPrimitive.Viewport` auto-scroll plus `ThreadPrimitive.ScrollToBottom`; parts render through `MessagePrimitive.Parts` / `MessagePrimitive.GroupedParts` render functions; reasoning + tool calls group under a new `ChainOfThought` accordion component.

**Tech Stack:** React, TypeScript, `@assistant-ui/react@0.16.1`, Tailwind utilities with CSS-variable tokens, Vitest + Testing Library.

**Spec:** docs/superpowers/specs/2026-12-31-aui-primitives-refactor-design.md

## Global Constraints

- `@assistant-ui/react` stays pinned at `0.16.1`; no new dependencies.
- Colors only from CSS variables (inline `style` uses `var(--…)` values; classes may use `bg-[var(--…)]`, `border-[var(--…)]`, `text-[var(--…)]`).
- Legacy `frontend/src/components/ChatView.tsx` untouched.
- Keep `data-testid="chat-scroll"` on the viewport and existing button labels/tests.
- Focused verification: `cd frontend && npx vitest run src/spike src/lib/noRawColors.test.ts src/App.test.tsx && npx tsc --noEmit`.

## Review Focus

- A user scrolled up when a new message arrives must not be yanked to the bottom; ScrollToBottom must appear only when away from the bottom.
- Streaming reasoning arriving with a trailing optimistic user row must render once (standalone path) and never attach to the previous turn.
- Tool calls and reasoning adjacent in one assistant message must stay in order inside the accordion; expanding/collapsing must not remount or hide message action buttons.
- Empty thread state must render when `chat.messages` contains only `context` rows.

---

### Task 1: Thread primitives — auto-scroll, ScrollToBottom, AuiIf empty state, drop dead composer

**Files:**
- Modify: `frontend/src/spike/AuiChatView.tsx`
- Modify: `frontend/src/App.tsx` (remove `showComposer={false}`)
- Test: `frontend/src/spike/AuiChatView.test.tsx`

**Interfaces:**
- Consumes: `ThreadPrimitive.Viewport`, `ThreadPrimitive.ScrollToBottom`, `AuiIf` from `@assistant-ui/react`.
- Produces: `AuiChatViewProps` without `showComposer`.

- [ ] **Step 1: Update tests** — replace the manual scroll test with one asserting `chat-scroll` viewport is present and `ThreadPrimitive.ScrollToBottom` (accessible name `Jump to latest message`) renders when scrolled away from the bottom and disappears after clicking; keep empty-state test (via `AuiIf`) and assert no `showComposer` prop.
- [ ] **Step 2: Run test to verify fail** — `cd frontend && npx vitest run src/spike/AuiChatView.test.tsx`.
- [ ] **Step 3: Implement** — remove `useEffect`/`useRef` scroll state, ResizeObserver, `jumpToLatest`, and the custom jump button; add `autoScroll` viewport with `data-testid="chat-scroll"`; render `ThreadPrimitive.ScrollToBottom aria-label="Jump to latest message"`; wrap empty paragraph in `<AuiIf condition={(s) => s.thread.isEmpty}>`; remove `showComposer` prop, `ComposerPrimitive` import/usage, and `showComposer={false}` in App.
- [ ] **Step 4: Run focused tests + tsc** — all pass.
- [ ] **Step 5: Commit.**

### Task 2: Message Parts render-function children

**Files:**
- Modify: `frontend/src/spike/AuiChatView.tsx`
- Test: `frontend/src/spike/AuiChatView.test.tsx`

**Interfaces:**
- Consumes: `MessagePrimitive.Parts` children `{({ part }) => …}` with `EnrichedPartState`.
- Produces: user message renders text via `PlainTextRenderer`; assistant parts dispatched by `part.type` (`text` → `MarkdownTextRenderer`, `reasoning` → `ReasoningRenderer`, `tool-call` → `part.toolUI ?? <ToolCallRenderer {...part} />`).

- [ ] **Step 1: Add/adjust test** — user text plain, assistant markdown strong, tool call renders via children path.
- [ ] **Step 2: Run fail.**
- [ ] **Step 3: Implement** — replace `components` prop with children render function; adjust `ReasoningRenderer`/`ToolCallRenderer` prop types if tsc requires.
- [ ] **Step 4: Run focused tests + tsc.**
- [ ] **Step 5: Commit.**

### Task 3: Chain of Thought accordion via GroupedParts

**Files:**
- Create: `frontend/src/spike/ChainOfThought.tsx`
- Modify: `frontend/src/spike/AuiChatView.tsx`
- Test: `frontend/src/spike/AuiChatView.test.tsx`

**Interfaces:**
- Consumes: `MessagePrimitive.GroupedParts`, `groupPartByType` with `{ reasoning: ["group-chainOfThought", "group-reasoning"], "tool-call": ["group-chainOfThought", "group-tool"] }`.
- Produces: assistant messages render `GroupedParts`; `group-chainOfThought` wraps children in `<ChainOfThought>` (button `aria-expanded`, default open, `data-testid="thinking-block"` region containing reasoning + tool cards); `text` leaves render `MarkdownTextRenderer`; `reasoning` leaves render `ReasoningRenderer`; `tool-call` leaves render `part.toolUI ?? <ToolCallRenderer {...part} />`.

- [ ] **Step 1: Write failing test** — assistant message with reasoning + tool call shows one `thinking-block` containing both the reasoning text and tool name; toggle button collapses them and `aria-expanded` flips.
- [ ] **Step 2: Run fail.**
- [ ] **Step 3: Implement** `ChainOfThought.tsx` (token-only styles) and switch assistant parts to `GroupedParts`.
- [ ] **Step 4: Run focused tests + tsc + noRawColors.**
- [ ] **Step 5: Commit.**
