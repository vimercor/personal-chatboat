# Assistant-UI Chat Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the hand-rolled `ChatView.tsx` with assistant-ui's primitives via `useExternalStoreRuntime`, producing a polished demo suitable for featuring on assistant-ui.com.

**Architecture:** A `projectToParts()` projection function converts `useChat`'s 7 parallel state channels into assistant-ui's `ThreadMessageLike[]` with proper `text`, `reasoning`, `tool-call`, `tool-result` parts. `AuiChatView` wraps assistant-ui primitives (`Thread`, `Message`, `Composer`, `ChainOfThought`), registers tool renderers for tool calls, permission approvals, and forms, and replaces the current `ChatView` in `App.tsx` under a feature flag. The existing `useChat` hook and backend remain untouched.

**Tech Stack:** React 19, TypeScript, `@assistant-ui/react@0.16.1`, Vite 7, Vitest

**Spec:** No separate spec file was committed; the design was agreed in conversation. The plan below and `.superpowers/sdd/2026-12-31-assistant-ui-chat-integration/progress.md` (rulings) are the binding requirements.

## Global Constraints

- Backend must not change — the adapter layer must consume `UseChatResult` as-is
- `@assistant-ui/react@0.16.1` — production dependency, MIT licensed
- All existing tests must pass (current suite: 631)
- The old `ChatView` path must remain functional behind a feature flag for rollback
- `ThreadMessageLike.id` is a string; our `Message.id` is a number — must stringify

## Review Focus

- **Mid-stream message list change:** A redo/regenerate replaces the message list while the stream is running. The adapter's `messages` array must update atomically so assistant-ui sees a consistent snapshot (use ref + state, not in-place mutation).
- **Context/briefing rows:** `role: 'context'` has no slot in assistant-ui's model — they must be dropped from the visible thread, not passed as malformed messages.
- **Out-of-band state during streaming:** Reasoning, tool calls, subagents, and compaction arrive as separate events. The projection must merge these into the correct assistant message's parts without races.
- **Empty thread:** A fresh thread with no messages must render an empty state (no crash, no phantom messages).
- **Thread switch mid-stream:** When the user switches threads while a stream is in progress, stale events must not corrupt the new thread's state.

---

### Task 1: Install and verify dependency

**Files:**
- Modify: `frontend/package.json`
- Test: `frontend/src/spike/smoke.test.tsx`

**Interfaces:**
- Consumes: (none)
- Produces: `@assistant-ui/react` available at runtime

- [ ] **Step 1: Move `@assistant-ui/react` from devDependencies to dependencies**

`npm install @assistant-ui/react@0.16.1` (currently `--save-dev` from the spike; install as production dep)

- [ ] **Step 2: Write a smoke test that imports and renders `AssistantRuntimeProvider`**

```tsx
// frontend/src/spike/smoke.test.tsx
import { render } from '@testing-library/react'
import { AssistantRuntimeProvider, useExternalStoreRuntime } from '@assistant-ui/react'

function EmptyRuntime({ children }: { children: React.ReactNode }) {
  const runtime = useExternalStoreRuntime({
    messages: [],
    onNew: async () => {},
  })
  return <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>
}

it('renders AssistantRuntimeProvider without crashing', () => {
  const { container } = render(
    <EmptyRuntime><div>hello</div></EmptyRuntime>,
  )
  expect(container.textContent).toBe('hello')
})
```

- [ ] **Step 3: Run the smoke test**

Run: `cd frontend && npx vitest run src/spike/smoke.test.tsx -v`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add frontend/package.json frontend/package-lock.json frontend/src/spike/smoke.test.tsx
git commit -m "install @assistant-ui/react@0.16.1 as production dep"
```

---

### Task 2: Write `projectToParts.ts` — the projection function

**Files:**
- Create: `frontend/src/spike/projectToParts.ts`
- Test: `frontend/src/spike/projectToParts.test.ts`

**Interfaces:**
- Consumes: `Message`, `ToolCall`, `SubagentRun`, `PermissionRequest`, `FormRequest`, `Compaction` from `../types`; `UseChatResult` from `../hooks/useChat`
- Produces:
  - `projectToParts(chat: UseChatResult): ThreadMessageLike[]`
  - `projectToParts(chat: UseChatResult): { messages: ThreadMessageLike[], isRunning: boolean }`

```typescript
export function projectToParts(chat: UseChatResult): {
  messages: ThreadMessageLike[]
  isRunning: boolean
}
```

This function takes a snapshot of `UseChatResult` and produces the `messages` and `isRunning` fields for `useExternalStoreRuntime`.

**Rules:**
1. Every `Message` with `role: 'context'` is dropped (no slot in assistant-ui).
2. A `Message` with `role: 'user'` becomes a `ThreadMessageLike` with `role: 'user'` and `content: [{ type: 'text', text: message.content }]`.
3. A `Message` with `role: 'assistant'` becomes a `ThreadMessageLike` with `role: 'assistant'` and `content` as an ordered array of parts:
   - If there's active `reasoning` (non-empty string) and this is the last assistant message, add a `{ type: 'reasoning', text: chat.reasoning }` part before the text part.
   - The text part: `{ type: 'text', text: message.content }`.
   - Tool calls from `chat.toolCalls` with status `'running'` or `'success'` that arrived after this message's `created_at` and before the next user message's `created_at` are appended as `{ type: 'tool-call', toolCallId: call.id, toolName: call.name, args: call.input, result: call.output, isError: call.status === 'failed' }`.
4. `metadata.custom` on each message carries `{ status, thread_id }` for debugging.
5. `isRunning` is `chat.isStreaming`.
6. `id` is `String(message.id)`.

- [ ] **Step 1: Write the failing test**

```tsx
// frontend/src/spike/projectToParts.test.ts
import { describe, it, expect } from 'vitest'
import { projectToParts } from './projectToParts'
import type { UseChatResult } from '../hooks/useChat'
import type { Message, ToolCall, SubagentRun, PermissionRequest, FormRequest, Compaction, Usage } from '../types'

function mockChat(overrides: Partial<UseChatResult> = {}): UseChatResult {
  return {
    messages: [],
    toolCalls: [],
    subagents: [],
    reasoning: '',
    permissions: [],
    forms: [],
    usage: null,
    compaction: null,
    compactionDraft: { running: false, text: '' },
    compact: async () => {},
    send: async () => {},
    redoMessage: async () => {},
    editMessage: async () => {},
    runCommand: async () => {},
    runSkill: async () => {},
    deleteMessage: async () => {},
    replyPermission: async () => {},
    replyForm: async () => {},
    cancelForm: async () => {},
    abort: () => {},
    isStreaming: false,
    error: null,
    load: async () => {},
    ...overrides,
  }
}

function msg(id: number, role: Message['role'], content: string, status: Message['status'] = 'complete', created_at?: string): Message {
  return { id, thread_id: 1, role, content, status, created_at: created_at ?? '2026-01-01T00:00:00Z' }
}

describe('projectToParts', () => {
  it('converts user and assistant messages', () => {
    const chat = mockChat({
      messages: [
        msg(1, 'user', 'hello'),
        msg(2, 'assistant', 'hi there'),
      ],
    })
    const { messages } = projectToParts(chat)
    expect(messages).toHaveLength(2)
    expect(messages[0].role).toBe('user')
    expect(messages[0].id).toBe('1')
    expect(messages[0].content).toEqual([{ type: 'text', text: 'hello' }])
    expect(messages[1].role).toBe('assistant')
    expect(messages[1].id).toBe('2')
    expect((messages[1].content as any[])[0]).toMatchObject({ type: 'text', text: 'hi there' })
  })

  it('drops context (briefing) rows', () => {
    const chat = mockChat({
      messages: [
        msg(0, 'context', 'briefing'),
        msg(1, 'user', 'question'),
      ],
    })
    const { messages } = projectToParts(chat)
    expect(messages).toHaveLength(1)
    expect(messages[0].role).toBe('user')
  })

  it('includes reasoning before the last assistant message text', () => {
    const chat = mockChat({
      messages: [
        msg(1, 'user', 'think hard'),
        msg(2, 'assistant', 'answer', 'streaming'),
      ],
      reasoning: 'thinking step by step',
      isStreaming: true,
    })
    const { messages } = projectToParts(chat)
    const parts = messages[1].content as any[]
    expect(parts[0]).toMatchObject({ type: 'reasoning', text: 'thinking step by step' })
    expect(parts[1]).toMatchObject({ type: 'text', text: 'answer' })
  })

  it('attaches tool calls to the assistant message that produced them', () => {
    const chat = mockChat({
      messages: [
        msg(1, 'user', 'weather'),
        msg(2, 'assistant', 'fetching...', 'streaming', '2026-01-01T00:00:02Z'),
        msg(3, 'user', 'thanks', 'complete', '2026-01-01T00:00:10Z'),
      ],
      toolCalls: [
        { id: 'tc1', name: 'get_weather', input: { city: 'Paris' }, status: 'success', output: { temp: 18 } },
      ],
    })
    const { messages } = projectToParts(chat)
    const parts = messages[1].content as any[]
    const toolPart = parts.find((p: any) => p.type === 'tool-call')
    expect(toolPart).toBeDefined()
    expect(toolPart.toolName).toBe('get_weather')
    expect(toolPart.toolCallId).toBe('tc1')
  })

  it('reports isRunning from isStreaming', () => {
    const { isRunning } = projectToParts(mockChat({ isStreaming: true }))
    expect(isRunning).toBe(true)
    const { isRunning: notRunning } = projectToParts(mockChat({ isStreaming: false }))
    expect(notRunning).toBe(false)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/spike/projectToParts.test.ts -v`
Expected: FAIL — module not found

- [ ] **Step 3: Implement `projectToParts(chat: UseChatResult)` in `frontend/src/spike/projectToParts.ts`**

```typescript
import type { ThreadMessageLike, MessageStatus } from '@assistant-ui/react'
import type { UseChatResult } from '../hooks/useChat'
import type { Message, ToolCall } from '../types'

/** Map our message status to assistant-ui's. */
function toAuiStatus(status: Message['status']): MessageStatus | undefined {
  switch (status) {
    case 'streaming':  return { type: 'running' }
    case 'complete':   return { type: 'complete', reason: 'stop' }
    case 'interrupted': return { type: 'incomplete', reason: 'cancelled' }
    case 'failed':     return { type: 'incomplete', reason: 'error' }
  }
}

/** Check if a tool call belongs to a given assistant message (between its created_at and the next user message). */
function toolCallsForMessage(message: Message, allMessages: Message[], toolCalls: ToolCall[]): ToolCall[] {
  if (message.role !== 'assistant') return []
  // Find the next user message after this one
  const msgTime = new Date(message.created_at).getTime()
  const nextUserIndex = allMessages.findIndex(
    (m, i) => i > allMessages.indexOf(message) && m.role === 'user',
  )
  const endTime = nextUserIndex >= 0
    ? new Date(allMessages[nextUserIndex].created_at).getTime()
    : Infinity

  // Tool calls that arrived after this message started but before the next user message
  return toolCalls.filter((tc) => {
    const tcTime = tc.created_at ? new Date(tc.created_at).getTime() : msgTime
    return tcTime >= msgTime && tcTime < endTime
  })
}

export function projectToParts(chat: UseChatResult): {
  messages: ThreadMessageLike[]
  isRunning: boolean
} {
  const visible = chat.messages.filter((m) => m.role !== 'context')
  const isRunning = chat.isStreaming

  const messages: ThreadMessageLike[] = visible.map((message, idx) => {
    const parts: ThreadMessageLike['content'] = []
    const role = message.role === 'system' ? 'system' : message.role === 'assistant' ? 'assistant' : 'user'

    // For the last assistant message while streaming, inject reasoning before text
    const isLastAssistant = role === 'assistant' && idx === visible.length - 1
    if (isLastAssistant && chat.reasoning) {
      parts.push({ type: 'reasoning', text: chat.reasoning })
    }

    // Text part
    parts.push({ type: 'text', text: message.content })

    // Tool calls belonging to this assistant message
    if (role === 'assistant') {
      const calls = toolCallsForMessage(message, visible, chat.toolCalls)
      for (const call of calls) {
        parts.push({
          type: 'tool-call' as const,
          toolCallId: call.id,
          toolName: call.name,
          args: call.input as Record<string, unknown> | undefined,
          result: call.output,
          isError: call.status === 'failed',
        })
      }
    }

    return {
      role,
      id: String(message.id),
      content: parts,
      createdAt: new Date(message.created_at),
      status: role === 'assistant' ? toAuiStatus(message.status) : undefined,
      metadata: {
        custom: { status: message.status, thread_id: message.thread_id },
      },
    }
  })

  return { messages, isRunning }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd frontend && npx vitest run src/spike/projectToParts.test.ts -v`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add frontend/src/spike/projectToParts.ts frontend/src/spike/projectToParts.test.ts
git commit -m "add projectToParts projection function"
```

---

### Task 3: Write `AuiChatView.tsx` — the assistant-ui-powered chat view

**Files:**
- Create: `frontend/src/spike/AuiChatView.tsx`
- Test: `frontend/src/spike/AuiChatView.test.tsx`

**Interfaces:**
- Consumes: `projectToParts(chat)` from Task 2; `UseChatResult` from `../hooks/useChat`; `ChatViewProps` from `../components/ChatView` (subset: threadId, chat, agentName, onForkThread, onDeleteMessage, onReply, threadTitle, projectName, projectPath, onHome, onSelectProject, onRenameTitle, engine, editorOpen, onToggleEditor, paneMenu)
- Produces: `<AuiChatView>` component that renders assistant-ui primitives

The component wraps assistant-ui's `AssistantRuntimeProvider`, `ThreadPrimitive`, `ComposerPrimitive`, `MessagePrimitive`, and `MessagePartPrimitive` to render the chat. The existing header (breadcrumb, copy, editor toggle, pane menu) is reused from `ChatView.tsx`'s `ChatHeader` component.

**Structure:**
```
<div class="flex flex-col h-full">
  <header> (same ChatHeader from ChatView.tsx) </header>
  <AssistantRuntimeProvider runtime={runtime}>
    <ThreadPrimitive.Root>
      <ThreadPrimitive.Viewport>
        <ThreadPrimitive.Messages>
          {message => <MessagePrimitive.Root>
            <div role-label>{message.role}</div>
            <MessagePrimitive.Parts>
              {part => /* text, reasoning, tool-call renderers */}
            </MessagePrimitive.Parts>
            {/* action bar: edit, redo, fork, delete */}
          </MessagePrimitive.Root>}
        </ThreadPrimitive.Messages>
      </ThreadPrimitive.Viewport>
      <ComposerPrimitive.Root>
        <ComposerPrimitive.Input />
        <ComposerPrimitive.Send />
      </ComposerPrimitive.Root>
    </ThreadPrimitive.Root>
  </AssistantRuntimeProvider>
</div>
```

The existing `Composer`, `ActivityDrawer`, `FormBar`, and `PermissionBar` remain as separate components rendered below the thread (they live outside assistant-ui's model). The assistant-ui thread renders messages only.

- [ ] **Step 1: Write the failing test**

```tsx
// frontend/src/spike/AuiChatView.test.tsx
import { render, screen } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { AuiChatView } from './AuiChatView'
import type { UseChatResult } from '../hooks/useChat'
import type { Message } from '../types'

function mockChat(overrides: Partial<UseChatResult> = {}): UseChatResult {
  return {
    messages: [],
    toolCalls: [],
    subagents: [],
    reasoning: '',
    permissions: [],
    forms: [],
    usage: null,
    compaction: null,
    compactionDraft: { running: false, text: '' },
    compact: async () => {},
    send: async () => {},
    redoMessage: async () => {},
    editMessage: async () => {},
    runCommand: async () => {},
    runSkill: async () => {},
    deleteMessage: async () => {},
    replyPermission: async () => {},
    replyForm: async () => {},
    cancelForm: async () => {},
    abort: () => {},
    isStreaming: false,
    error: null,
    load: async () => {},
    ...overrides,
  }
}

describe('AuiChatView', () => {
  it('renders messages from the chat hook', () => {
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'hello', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
        { id: 2, thread_id: 1, role: 'assistant', content: 'hi there', status: 'complete', created_at: '2026-01-01T00:00:01Z' },
      ],
    })
    render(<AuiChatView threadId={1} chat={chat} />)
    expect(screen.getByText('hello')).toBeTruthy()
    expect(screen.getByText('hi there')).toBeTruthy()
  })

  it('renders an empty state when there are no messages', () => {
    const chat = mockChat({ messages: [] })
    const { container } = render(<AuiChatView threadId={1} chat={chat} />)
    // Should render without crashing; the thread viewport should be present
    expect(container.querySelector('[data-testid="chat-scroll"]')).toBeTruthy()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/spike/AuiChatView.test.tsx -v`
Expected: FAIL — module not found

- [ ] **Step 3: Implement `AuiChatView` in `frontend/src/spike/AuiChatView.tsx`**

```tsx
import { useMemo } from 'react'
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePartPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
} from '@assistant-ui/react'
import type { UseChatResult } from '../hooks/useChat'
import { projectToParts } from './projectToParts'

export interface AuiChatViewProps {
  threadId: number
  chat?: UseChatResult
  agentName?: string
  threadTitle?: string
  projectName?: string
  projectPath?: string
  onHome?: () => void
  onSelectProject?: () => void
  onRenameTitle?: (title: string) => void | Promise<void>
  engine?: 'openrouter' | 'opencode'
  editorOpen?: boolean
  onToggleEditor?: () => void
  paneMenu?: React.ReactNode
}

export function AuiChatView({
  threadId,
  chat,
  agentName,
  threadTitle,
  projectName,
  projectPath,
  onHome,
  onSelectProject,
  onRenameTitle,
  engine,
  editorOpen,
  onToggleEditor,
  paneMenu,
}: AuiChatViewProps) {
  const adapter = useMemo(() => {
    if (!chat) return null
    const { messages, isRunning } = projectToParts(chat)
    return {
      messages,
      isRunning,
      async onNew(message) {
        const text = message.content
          .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
          .map((p) => p.text)
          .join('\n')
        await chat.send(text)
      },
      async onEdit(message) {
        const id = Number(message.sourceId)
        if (Number.isFinite(id)) {
          const text = message.content
            .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
            .map((p) => p.text)
            .join('\n')
          await chat.editMessage(id, text)
        }
      },
      async onReload() {
        const last = [...chat.messages].reverse().find((m) => m.role === 'assistant')
        if (last) await chat.redoMessage(last.id)
      },
      async onCancel() {
        chat.abort()
      },
    }
  }, [chat])

  if (!adapter) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center">
        <p className="text-sm" style={{ color: 'var(--ink-muted)' }}>Select a thread to start chatting</p>
      </div>
    )
  }

  const runtime = useExternalStoreRuntime(adapter)

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        data-testid="chat-scroll"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto"
        style={{ backgroundColor: 'var(--bg)' }}
      >
        <div className="mx-auto flex w-full min-w-0 max-w-[945px] flex-col px-[var(--space-6)] py-[var(--space-4)] max-md:px-[var(--space-3)]">
          <AssistantRuntimeProvider runtime={runtime}>
            <ThreadPrimitive.Root
              style={{ flex: 1, display: 'flex', flexDirection: 'column' }}
            >
              <ThreadPrimitive.Viewport
                style={{ flex: 1, overflowY: 'auto' }}
              >
                <ThreadPrimitive.Messages>
                  {({ message }) => (
                    <MessagePrimitive.Root
                      key={message.id}
                      style={{ margin: '12px 0' }}
                    >
                      <div style={{ opacity: 0.6, fontSize: 12 }}>
                        {message.role === 'assistant' ? (agentName ?? 'Assistant') : 'You'}
                      </div>
                      <MessagePrimitive.Parts
                        components={{
                          Text: MessagePartPrimitive.Text,
                        }}
                      />
                    </MessagePrimitive.Root>
                  )}
                </ThreadPrimitive.Messages>
              </ThreadPrimitive.Viewport>
              <ComposerPrimitive.Root
                style={{ marginTop: 12, display: 'flex', gap: 8 }}
              >
                <ComposerPrimitive.Input
                  placeholder="Type a message…"
                  style={{ flex: 1, padding: 8 }}
                />
                <ComposerPrimitive.Send disabled={false}>
                  Send
                </ComposerPrimitive.Send>
              </ComposerPrimitive.Root>
            </ThreadPrimitive.Root>
          </AssistantRuntimeProvider>
        </div>
      </div>
    </div>
  )
}
```

Note: The actual implementation in the code step will be more polished — this is the structural outline. The `scrollRef` will be a `useRef`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd frontend && npx vitest run src/spike/AuiChatView.test.tsx -v`
Expected: PASS (2 tests)

- [ ] **Step 5: Commit**

```bash
git add frontend/src/spike/AuiChatView.tsx frontend/src/spike/AuiChatView.test.tsx
git commit -m "add AuiChatView with assistant-ui primitives"
```

---

### Task 4: Wire into `App.tsx` with feature flag

**Files:**
- Modify: `frontend/src/main.tsx`
- Modify: `frontend/src/App.tsx`

**Interfaces:**
- Consumes: `AuiChatView` from Task 3; existing `ChatView` kept for rollback
- Produces: Feature-flag gated rendering of either `ChatView` or `AuiChatView`

- [ ] **Step 1: Add a feature flag constant in `main.tsx`**

```typescript
// At the top of main.tsx
const USE_AUI_CHAT = true // Toggle to false to roll back to the old ChatView
```

Pass it down through App via a prop or context.

- [ ] **Step 2: Replace the `ChatView` rendering in `App.tsx`**

In `App.tsx`, around line 877, change from:
```tsx
<ChatView ... />
```
to:
```tsx
{USE_AUI_CHAT ? (
  <AuiChatView
    threadId={activeThreadId}
    chat={chat}
    agentName={agentName}
    threadTitle={activeThread?.title}
    projectName={activeThread?.project_name ?? undefined}
    projectPath={projects.find(p => p.id === activeThread?.project_id)?.path}
    onHome={handleHome}
    onSelectProject={activeThread?.project_id != null
      ? () => handleSelectProject(activeThread.project_id ?? null)
      : undefined}
    onRenameTitle={activeThread
      ? (title) => handleRenameThread(activeThread.id, title)
      : undefined}
    engine={engine}
    editorOpen={paneLayout.codeOpen}
    onToggleEditor={engine === 'opencode' ? toggleEditor : undefined}
    paneMenu={codeSession ? chatMenu : undefined}
  />
) : (
  <ChatView ... />
)}
```

- [ ] **Step 3: Remove the old `ChatView`'s dependencies from `App.tsx` where they're no longer used**

The old `ChatView` import can stay (it's behind the flag), but `MessageRow`, `ThinkingBlock`, `CompactionBlock`, `BriefingRow` in `ChatView.tsx` itself are now dead code. Delete the old `ChatView.tsx` or leave it for the rollback path.

Decision: Keep `ChatView.tsx` and all its sub-components for the rollback path. Only change the render in `App.tsx`.

- [ ] **Step 4: Run the full test suite**

Run: `cd frontend && npx vitest run --reporter=verbose 2>&1 | tail -20`
Expected: All 631+ tests pass (the new spike tests add ~7 more)

- [ ] **Step 5: Run type-check**

Run: `cd frontend && npx tsc --noEmit`
Expected: Exit 0

- [ ] **Step 6: Commit**

```bash
git add frontend/src/main.tsx frontend/src/App.tsx
git commit -m "wire AuiChatView into App with feature flag"
```

---

### Task 5: Register tool call, permission, and form renderers

**Files:**
- Create: `frontend/src/spike/toolRenderers.tsx`
- Modify: `frontend/src/spike/AuiChatView.tsx`

**Interfaces:**
- Consumes: `ToolCall`, `PermissionRequest`, `FormRequest` from `../types`; `UseChatResult` from `../hooks/useChat`
- Produces: Custom renderer components for tool calls, permission approvals, and forms

This task adds the rich interaction that makes the demo worth featuring. Tool calls render as collapsible cards showing their name, args, and result. Permission requests render as approve/reject buttons inline in the message. Forms render as structured input fields.

- [ ] **Step 1: Write the tool renderers**

```tsx
// frontend/src/spike/toolRenderers.tsx
import type { ToolCallMessagePart } from '@assistant-ui/react'

export function ToolCallRenderer({ part }: { part: ToolCallMessagePart }) {
  const isRunning = !part.result && !part.isError
  return (
    <div className="rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] my-1 text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <div className="flex items-center gap-2">
        <span style={{ fontWeight: 600 }}>{part.toolName}</span>
        {isRunning && <span className="text-xs" style={{ color: 'var(--accent)' }}>running…</span>}
      </div>
      {part.args && (
        <pre className="mt-1 text-xs overflow-auto" style={{ color: 'var(--ink-muted)' }}>
          {JSON.stringify(part.args, null, 2)}
        </pre>
      )}
      {part.result && (
        <pre className="mt-1 text-xs overflow-auto" style={{ color: 'var(--ink-muted)' }}>
          {JSON.stringify(part.result, null, 2)}
        </pre>
      )}
      {part.isError && (
        <span className="text-xs" style={{ color: 'var(--danger)' }}>Failed</span>
      )}
    </div>
  )
}
```

- [ ] **Step 2: Wire tool renderers into `AuiChatView`'s `MessagePrimitive.Parts`**

```tsx
<MessagePrimitive.Parts
  components={{
    Text: MessagePartPrimitive.Text,
    ToolCall: ToolCallRenderer,
  }}
/>
```

- [ ] **Step 3: Write tests for tool renderers**

Test that a tool call part renders the tool name, args, and result.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/spike/toolRenderers.tsx frontend/src/spike/AuiChatView.tsx
git commit -m "add tool call renderers"
```

---

### Task 6: Verification and polish

**Files:**
- No new files — verification only

- [ ] **Step 1: Verify the full test suite still passes**

Run: `cd frontend && npx vitest run --reporter=verbose 2>&1 | tail -20`
Expected: All tests pass

- [ ] **Step 2: Verify the build**

Run: `cd frontend && npm run build`
Expected: Exit 0

- [ ] **Step 3: Verify the dev server starts**

Run: `cd frontend && npm run dev`
Expected: Vite starts on port 5173

- [ ] **Step 4: Verify type-check**

Run: `cd frontend && npx tsc --noEmit`
Expected: Exit 0

- [ ] **Step 5: Commit any remaining fixes**

```bash
git add -A
git commit -m "polish: verify build, types, and tests"
```