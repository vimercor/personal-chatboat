# Elements UX redesign — design

Date: 2026-12-31
Status: approved (A-first phased; B and C after user tests A)

## Intent

Bring the assistant-ui Elements visual grammar into the app, starting with
the composer. The user wants runs to feel like one cohesive surface:
composer bar with a toolbar rail, model/agent pills, a context ring, and
Enhance where the voice control sits in the reference design.

The full improvement inventory from the brainstorming session is grouped
into phases A, B and C. **All three are required**; we build and verify A,
the user tests it, then B, then C.

## Constraints

- Colors only from CSS variables (`noRawColors.test.ts` stays green).
- No new dependencies (no shadcn registry, no lucide, no Base UI, no `cn`).
- Keep existing palette/tokens, 240px rail, routes and behavior.
- Keep all existing features and accessible names; update tests that query
  replaced controls (never delete tests).
- Backend behavior compatible; legacy `ChatView` still works behind
  `VITE_AUI_CHAT`.
- Never commit to `main`/`master`; merge requires explicit confirmation.

## Phase A — Composer cluster (this pass)

### A1. Composer bar
- `Composer.tsx`: rounded paper bar (`radius-lg`, `surface`, `edge`,
  focus-within accent), auto-growing textarea (1 row minimum) instead of
  fixed `rows={3}`.
- Toolbar rail below the input: left group (agent pill, model pill,
  commands), right group (context ring, Enhance, Send/Stop).
- `Send` becomes the circular ink button and swaps to a square Stop button
  while streaming. Remove the separate Stop row above the ActivityDrawer
  when `USE_AUI_CHAT` is on (keep legacy path behavior).
- Preserve Enter/Shift+Enter, `@` mention picker, draft persistence, and
  every existing `aria-label` / `title` / visible text consumers/tests rely on.

### A2. Enhance replaces the voice slot
- The reference composer-voice button position becomes the Enhance button:
  sparkle icon + label, `Enhance` → `Enhancing…` → `Undo` on success,
  inline error, never sends. Uses existing `enhancePrompt` API and
  unchanged draft-changed safeguard.

### A3. Model & agent pills (composer-model-picker + reasoning-effort)
- Replace OpenCode `Model` and `Variant` `<select>`s with a pill trigger
  that opens a menu: provider-grouped model list, selected check, and the
  model's `variants` rendered as an effort control (`Default` + variants).
- Agent `<select>` becomes an agent pill/menu in the same rail (thread
  agent switch, same API calls as today).
- Keyboard: Escape closes, Enter/Space opens, click-outside closes.
- Keep the existing accessible semantics as combobox/listbox roles; rewrite
  `OpenCodeControls.test.tsx` queries accordingly.

### A4. Slash commands & skills
- Typing `/` at the start of the draft opens a floating menu above the
  input listing OpenCode commands and skills, filtered as you type.
  Selecting a command fills `/name `; selecting a skill invokes `runSkill`.
- Remove the `Command…` and `Skill…` selects from the rail.
- Keep `parseCommandDraft` send behavior intact; unknown `/` text still
  sends as prose.

### A5. Context ring + breakdown + Compact
- Prefer real data: expose current context occupancy and model window.
  - Backend: include `contextWindow` (OpenCode model `limit.context`, if
    provider metadata has it; omit/null when unknown) on
    `/api/opencode/models` entries, and per-thread latest context tokens
    (latest assistant turn input tokens, falling back to cumulative usage)
    on `/api/threads/{id}/opencode` state.
  - If the provider data has no window, the ring degrades to token/cost
    display and Compact action only (no fake percentage).
- Ring button in the composer rail; hover/focus opens a panel with a
  stacked bar (system/tools/messages when data allows, otherwise
  input/output/cache), legend, used/limit, and a **Compact** button
  (replaces the loose Compact button in the composer actions).
- Color past 85% uses `--danger`/`--accent` tokens, not raw red.

### A6. `@` mentions restyle
- Restyle the existing mention dropdown to the same floating-menu surface
  as the slash menu. Behavior unchanged.

### A7. Composer-adjacent extras (low cost)
- Draft restore hint: when a thread opens with a non-empty persisted
  draft, show a small dismissible "Draft restored" note above the input
  (data already in `lib/drafts.ts`).
- Selection toolbar / Quote: selecting message text shows a floating
  "Quote" action that inserts `> …` at the start of the composer draft.
  Pure frontend; no backend change.

## Phase B — Run, streaming & transcript (after A tests)

- background-inbox + connection-state: UX for runs surviving navigation/
  page close (pairs with the backend run-manager refactor).
- stopped-run "Continue" action on interrupted rows.
- error-state quiet banner with retry.
- empty-state first screen.
- message-actions hover affordance polish.
- edit-message notice "N later replies will be replaced".
- message-timing (needs SSE timing fields).
- cost-meter from existing `Usage`.
- scroll-anchor behavior alignment.
- conversation-map turn rail.
- conversation-search in-thread search.
- thread-search sidebar search restyle (if applicable).
- day-separator timestamps.
- follow-up-suggestions (needs backend).
- thinking-indicator / agent-status header pill.
- tool-timeline feeding ChangesList.

## Phase C — OpenCode, code pane & agent controls

- approval-card / permission-grant for permission requests.
- elicitation-form / option-list / question-flow for forms.
- memory-chips (backend `agent_memory.py`).
- agent-card for AgentModal/new chat picker.
- file-tree + tool-timeline in ChangesList.
- code-diff / reviewable-diff restyle in CodePane.
- terminal-block / code-runner for tool outputs if shown in transcript.
- shiki-highlighter deferral idea (keep highlight.js; defer if needed).
- markdown-text styling alignment.
- mermaid/math only if needed later.

## Out of scope

- Voice / read-aloud / orb elements (replaced by Enhance).
- Generative-UI cards, cloud/onboarding/quota elements.
- Assistant modal/sidebar, shared-conversation, checkpoints, message
  branches (Replace model contract).

## Approaches considered

1. **Incremental rail inside existing `Composer.tsx`** (chosen): keep the
   shared component and props, add menus/popovers and one backend model/
   state field addition. Low risk, both engines keep working.
2. **Full assistant-ui elements copy-in** (registry components): rejected —
   adds Base UI/lucide/`cn` dependencies and duplicates runtime bindings
   we already own.
3. **Rewrite composer per engine**: rejected — doubles maintenance and
   breaks legacy `VITE_AUI_CHAT` path.

## Testing & verification for A

- `frontend`: focused vitest (`Composer`, `OpenCodeControls`, `App`,
  `AuiChatView`, `noRawColors`), then full suite; `tsc --noEmit`; build.
- `backend`: pytest for opencode model/state endpoints.
- Manual check on `http://localhost:5173` with backend `:8000` from
  worktree, using thread 225.
