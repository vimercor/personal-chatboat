# assistant-ui primitives refactor — design

## Intent

Bring the assistant-ui chat view (`frontend/src/spike/AuiChatView.tsx`) in line
with the current Thread, Message, and Chain of Thought primitive documentation
(assistant-ui.com/docs/primitives/{thread,message,chain-of-thought}), replacing
the older hand-rolled patterns while keeping every existing feature and the
"Quiet shell" styling.

## Goals

- Thread: rely on `ThreadPrimitive.Viewport` built-in auto-scroll and
  `ThreadPrimitive.ScrollToBottom`, use `AuiIf` for the empty state, drop the
  hand-rolled scroll listeners/effects/ResizeObserver and custom jump button.
- Message: use the `MessagePrimitive.Parts` render-function children API
  instead of the `components` prop; assistant messages use
  `MessagePrimitive.GroupedParts` with `groupPartByType`.
- Chain of Thought: group adjacent reasoning and tool-call parts into one
  collapsible "Thinking" accordion (docs mark `ChainOfThoughtPrimitive` legacy;
  `GroupedParts` is the recommended API). Accordion defaults open, matching
  today's `ThinkingBlock` behavior, and toggles through an
  `aria-expanded` button.
- Remove the dead embedded `ComposerPrimitive` path (`showComposer` prop);
  App always hosts its own composer outside the thread.

## Non-goals

- Legacy `ChatView.tsx` is untouched.
- No backend, hook (`useChat`), or `projectToParts` contract changes.
- No new dependencies; `@assistant-ui/react` stays pinned at `0.16.1`
  (verified to export all APIs used above).

## Constraints

- Colors only from CSS variables (`noRawColors.test.ts` stays green).
- Keep existing `aria-label` / `role` / `title` / `data-testid` / visible text
  used by tests; keep `data-testid="chat-scroll"` on the viewport.
- Running dev server on `:5173` (`VITE_AUI_CHAT=true`) hot-reloads changes.

## Approach

Single approach: refactor `AuiChatView.tsx` in place plus a new
`frontend/src/spike/ChainOfThought.tsx` accordion component, update
`toolRenderers.tsx` only where the leaf props need adjusting, and update the
spike tests. Thread, Message, and Chain of Thought changes stay in one file
family so behavior checks (message actions, scroll, reasoning ownership) remain
co-located.

## Parts left to the builder

- Exact accordion markup (button + region) using token-only classes/inline
  token styles.
- Whether `ToolCallRenderer` props need a structural adjustment for
  `EnrichedPartState` leaves.
