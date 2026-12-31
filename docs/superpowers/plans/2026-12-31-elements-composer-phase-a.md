# Elements Composer (Phase A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the chat composer on the assistant-ui Elements composer grammar: rail layout, Enhance in the voice slot, model/agent pills, `/` command menu, context ring with breakdown + Compact, plus draft-restore hint and quote-selection.

**Architecture:** Keep `Composer.tsx` as the shared stateful input (both engines), add a small `ContextRing.tsx`, convert `OpenCodeControls` selects into pill/listbox menus, and move command/skill picking into a `/` menu fed by data already loaded in `App`. Backend adds two optional fields for the context ring (`contextWindow` on models, `contextTokens` on thread state). All styling uses existing CSS variables and `icons.tsx`; no new dependencies.

**Tech Stack:** React 19, TypeScript, Vite, Tailwind v4 utilities with CSS-var colors, Vitest + Testing Library, FastAPI + pytest, SQLite.

**Spec:** `docs/superpowers/specs/2026-12-31-elements-ux-redesign-design.md`

## Global Constraints

- Colors only from CSS variables (`noRawColors.test.ts` green); no raw Tailwind palette classes.
- No new dependencies.
- Keep all existing features and accessible names where possible; rewrite replaced-control tests, never delete tests.
- Legacy `ChatView` path must keep working (`VITE_AUI_CHAT` off).
- Backend response additions must be optional/nullable so old clients are unaffected.

## Review Focus

- **OpenCode server down / slow**: `getOpenCodeState` and `/api/opencode/models` must still render composer without context ring data; never block typing.
- **Empty or unknown model window**: no fake ring percentage; context panel shows token count and Compact only.
- **Model/agent menu race**: switching fails → previous value restored and error visible; clicking outside/Escape closes menu without switching.
- **Enhance in-flight edits**: draft changed while enhancing must not be overwritten (existing safeguard preserved).
- **`/` not at start of message**: prose/paths like `src/a/b` or `and/or` must not open the slash menu; sends as ordinary text.
- **Selection quote**: selecting inside code blocks or outside the transcript must not inject a quote; whitespace must be trimmed.

---

### Task 1: Backend context data (models window + latest context tokens)

**Files:**
- Modify: `backend/app/providers/opencode.py` (no change expected if transcript already returns tokens; verify shape)
- Modify: `backend/app/services/opencode_chat.py`
- Modify: `backend/app/api/opencode.py`
- Modify: `backend/app/api/threads.py`
- Test: `backend/tests/test_opencode.py`

**Interfaces:**
- Produces: `opencode_chat.latest_context_tokens(session_id: str) -> int | None` — async; reads `opencode.transcript(session_id)`, finds newest item with `type == "assistant"` and a dict `tokens`, returns `int(input) + int(cache.read) + int(cache.write)` (missing values 0), `None` when absent or `OpenCodeError`.
- Produces: `/api/opencode/models` item adds `"contextWindow": int | None` from `item["limit"]["context"]` when positive int, else `None`.
- Produces: `/api/threads/{id}/opencode` adds `"contextTokens": int | None`.

- [ ] **Step 1: Write failing backend tests** in `backend/tests/test_opencode.py`:

```python
def test_models_expose_context_window(client, monkeypatch):
    async def fake_list_models():
        return [{
            "providerID": "openai", "modelID": "gpt-test", "name": "GPT Test",
            "status": "active", "limit": {"context": 128000}, "variants": [],
        }]
    monkeypatch.setattr(opencode, "list_models", fake_list_models)
    body = client.get("/api/opencode/models").json()
    assert body["models"][0]["contextWindow"] == 128000

def test_state_exposes_context_tokens_from_latest_assistant(client, conn, monkeypatch):
    thread = _create_thread(client)  # helper already exists in this file
    # seed mapping the same way existing tests do (see test_revert_* fixtures)
    # ...
    async def fake_transcript(session_id):
        return [
            {"type": "assistant", "id": "m1", "tokens": {"input": 100, "output": 20, "cache": {"read": 900, "write": 40}}},
            {"type": "assistant", "id": "m2", "tokens": {"input": 200, "output": 10, "cache": {"read": 1000, "write": 0}}},
        ]
    monkeypatch.setattr(opencode, "transcript", fake_transcript)
    body = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert body["contextTokens"] == 1200

def test_state_context_tokens_none_when_transcript_fails(client, conn, monkeypatch):
    # same seeded thread; transcript raises opencode.OpenCodeError("down")
    body = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert body["contextTokens"] is None
```

(Use the file's existing seeding pattern for an OpenCode-mapped thread; query `opencode_threads`/mapping helper the tests already use.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_opencode.py -q -k "context_window or context_tokens"`
Expected: FAIL (`contextWindow`/`contextTokens` missing).

- [ ] **Step 3: Implement**
- `opencode_chat.py`: add `async def latest_context_tokens(session_id: str) -> int | None` as specified; catch `opencode.OpenCodeError` and return `None`; ignore non-int values.
- `api/opencode.py` `list_models`: add `"contextWindow": _context_window(item)` with module helper returning `limit.context` when `isinstance(..., int) and > 0`.
- `api/threads.py` `get_opencode_state`: `context_tokens = await opencode_chat.latest_context_tokens(str(mapping["session_id"]))` and include `"contextTokens": context_tokens` in the response.
- Frontend `frontend/src/api/opencode.ts`: add `contextWindow?: number | null` to `OpenCodeModel`, `contextTokens?: number | null` to `OpenCodeState`.

- [ ] **Step 4: Run tests to verify pass**

Run the pytest command above; expected PASS. Also run full `pytest tests/test_opencode.py -q`.
- [ ] **Step 5: Commit** backend + frontend API type change.

---

### Task 2: ContextRing component

**Files:**
- Create: `frontend/src/components/ContextRing.tsx`
- Test: `frontend/src/components/ContextRing.test.tsx`

**Interfaces:**
- `export interface ContextSegment { label: string; tokens: number }`
- `export function ContextRing(props: { used: number; limit?: number | null; segments?: ContextSegment[]; onCompact?: () => void; compactDisabled?: boolean; compacting?: boolean }): ReactElement`
- Button `aria-label="Context usage"`, `aria-expanded`; click toggles a panel (`role="region"`, `aria-label="Context breakdown"`). Ring shows percentage of `used/limit` when limit > 0; hides percentage when limit is null/0 or used is 0? (show `0%` only when limit valid). >85% uses `text-[var(--danger)]`/`stroke-[var(--danger)]`.
- Panel: header `Context`, `used / limit` formatted (`formatTokens` = `<1000` raw, else one-decimal `k`), stacked bar from `segments` (or single `used` slice), legend rows, headroom row (`limit - used`, clamped 0). Compact button rendered only when `onCompact` provided, `aria-label="Compact conversation"`, label `Compact` / `Compacting…`, disabled when `compactDisabled`.
- Only token color classes / inline CSS var styles.

- [ ] **Step 1: Write failing tests** (`ContextRing.test.tsx`):
  - renders ring button; click opens panel with `used`/`limit` and percentage.
  - hides percentage and headroom when `limit` null; still shows Compact when `onCompact`.
  - Compact click calls `onCompact`, disabled prop respected, `compacting` shows `Compacting…`.
  - `used > 0.85 * limit` applies danger token class/color; below does not.
  - segments render legend labels/tokens.
- [ ] **Step 2: Run vitest** `npx vitest run src/components/ContextRing.test.tsx`; expect fail (module missing).
- [ ] **Step 3: Implement `ContextRing.tsx`** using inline SVG ring (circle radius 7, `strokeDasharray`, `strokeDashoffset`), `ChevronRightIcon` from `icons.tsx` if helpful, panel absolutely positioned above toolbar (`absolute bottom-full right-0 mb-2 ...`), close on Escape and click-outside via `useEffect` document listener.
- [ ] **Step 4: Run tests**; expect PASS; run `src/lib/noRawColors.test.ts`.
- [ ] **Step 5: Commit**.

---

### Task 3: Composer shell, auto-grow, Send↔Stop, rail, Enhance slot

**Files:**
- Modify: `frontend/src/components/Composer.tsx`
- Modify: `frontend/src/components/Composer.test.tsx`
- Modify: `frontend/src/App.tsx`

**Interfaces:**
- `ComposerProps` adds:
  - `streaming?: boolean`
  - `onStop?: () => void`
  - `contextUsage?: { used: number; limit?: number | null; segments?: ContextSegment[] }`
  - `slashItems?: SlashItem[]` where `export interface SlashItem { kind: 'command' | 'skill'; name: string; description?: string | null }`
  - `onRunSkill?: (skillId: string) => void`
  - `restoredDraft?: string | null` (non-empty on thread switch when a draft was restored; local dismissed state)
- Behavior: textarea `rows={1}` grows on change (height = min(scrollHeight, 200)px); toolbar prop (`toolbar`) renders **below** the textarea as left rail; right rail has `ContextRing` (when `contextUsage` given, passing existing compact props), undo (when applicable), Enhance button, Send **or** Stop (circular ink buttons, `aria-label="Send"` / `aria-label="Stop generating"`). While `streaming`, Stop calls `onStop` and Send is not rendered.
- Compact button no longer rendered loose; existing `onCompact`/`compactDisabled`/`compacting` flow into ContextRing. When `contextUsage` absent but `onCompact` given, render ContextRing with `used: 0, limit: null` so Compact remains reachable.
- Keep `data-composer-shell`, focus-within border classes, existing aria labels/text and draft restore hint (`Draft restored` + `Dismiss`).

- [ ] **Step 1: Update/extend tests** (`Composer.test.tsx`):
  - existing Enhance tests unchanged names/assertions; plus button is in right rail and still labelled /enhance/i.
  - Compact tests: open `Context usage` first, then query `Compact conversation`; missing `onCompact` hides it; disabled/compacting in panel.
  - new: `streaming` renders Stop (`aria-label="Stop generating"`), hides Send, click calls `onStop`.
  - new: draft restored note shows when `restoredDraft` non-empty and hides on Dismiss.
  - old `keeps Enhance, Compact, and Send visible...` rewritten to check Enhance/Send in shell and Compact inside context panel.
- [ ] **Step 2: Run `npx vitest run src/components/Composer.test.tsx`**; expect failures.
- [ ] **Step 3: Implement `Composer.tsx` changes** (keep enhance logic untouched; auto-grow via ref callback; use `ArrowUpIcon`/`SquareIcon` style icons from `icons.tsx` — add missing icons there if absent).
- [ ] **Step 4: Run tests + noRawColors**; expect PASS.
- [ ] **Step 5: App wiring**: pass `streaming={chat.isStreaming}`, `onStop={handleAbort}`; hide external Stop row when `USE_AUI_CHAT` (`chat.isStreaming && !USE_AUI_CHAT`); pass `contextUsage` from `chat.contextTokens` + model window callback (see Task 5). Keep legacy path unchanged.
- [ ] **Step 6: Run `npx vitest run src/App.test.tsx`**; update stop-button tests for AUI-off path only; expect PASS.
- [ ] **Step 7: Commit**.

---

### Task 4: OpenCode model/agent pill menus

**Files:**
- Modify: `frontend/src/components/ChatView.tsx` (`OpenCodeControls`)
- Modify: `frontend/src/components/OpenCodeControls.test.tsx`
- Modify: `frontend/src/App.tsx` (remove command/skill props; add `onModelWindowChange`)

**Interfaces:**
- `OpenCodeControls` props become: `{ threadId: number; disabled: boolean; onAgentChange?: (agent: string) => void; onModelWindowChange?: (contextWindow: number | null) => void }` (command/skill props removed; handled by Composer slash menu in Task 5).
- Renders pill buttons:
  - Agent: `aria-label="OpenCode agent"`, `aria-haspopup="listbox"`, `aria-expanded`; menu `role="listbox"` options text agent names; select → `switchOpenCodeAgent`, on failure restore + inline `role="alert"` (existing text).
  - Model: `aria-label="OpenCode model"`, shows selected model name or `Default`; menu groups by `providerID` with heading and `role="option"` items; select → `switchOpenCodeModel(threadId, id)` with rollback.
  - Variant/effort: when selected model has variants, menu shows an `Effort` section with `Default` + variants; option label text variant id (`low`, `high`); selecting calls `switchOpenCodeModel(threadId, id)` or `model#variant`, with rollback. No separate select.
  - On load and successful agent switch, call `onModelWindowChange(models.find(m => m.id === model)?.contextWindow ?? null)`.
- Escape closes menu, click-outside closes; disabled disables triggers.
- Keep all existing behavior: variant sync after agent switch, agent reported on load/success, errors visible.

- [ ] **Step 1: Rewrite `OpenCodeControls.test.tsx`** using `getByRole('button', {name: 'OpenCode agent'})` → click → `getByRole('option', {name: 'build-chat'})`; same for model/effort; preserve test intents (switch, rollback, sync, report agent, windows callback).
- [ ] **Step 2: Run `npx vitest run src/components/OpenCodeControls.test.tsx`**; expect failures.
- [ ] **Step 3: Implement menus in `ChatView.tsx`** (small internal `PillMenu` helper component in same file; keyboard/outside-click; group models). Use tokens only.
- [ ] **Step 4: Run tests**; expect PASS.
- [ ] **Step 5: Commit**.

---

### Task 5: Slash command + skill menu in Composer

**Files:**
- Modify: `frontend/src/components/Composer.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/components/Composer.test.tsx`
- Modify: `frontend/src/components/OpenCodeControls.test.tsx` (ensure old command/skill test removed/relocated)

**Interfaces:**
- Composer detects slash menu when draft is `/` + optional non-space prefix with no whitespace yet (`/^\/[^\s]*$/`). Filters `slashItems` by case-insensitive name startsWith prefix. Shows listbox `aria-label="Slash commands"` above input with option rows `/name` + description; ArrowUp/Down/Enter/Tab select, Escape closes (leaves draft); mouse click selects.
- Selecting `kind === 'command'`: `onDraftChange('/' + name + ' ')`, keeps focus. Selecting `kind === 'skill'`: `onRunSkill?.(name)` then `onDraftChange('')`.
- App loads `getOpenCodeSkills()` in the existing OpenCode effect alongside commands; builds `slashItems` from `opencodeCommands` + `opencodeSkills` for engine `opencode`; passes `onRunSkill={(id) => void chat.runSkill(id)}`.
- `@` mention picker keeps existing behavior, restyled to same floating panel look.

- [ ] **Step 1: Add failing tests** in `Composer.test.tsx`:
  - typing `/in` shows `Slash commands` with `/init`; Enter inserts `/init ` and does not send.
  - selecting skill row calls `onRunSkill('review')` and clears draft.
  - typing `and/or` or `src/a/b` does not open menu; Enter sends.
  - Escape closes menu and preserves draft.
- [ ] **Step 2: Run tests**; expect fail.
- [ ] **Step 3: Implement in Composer**; remove command/skill selects from `OpenCodeControls` if not already in Task 4 and update App props.
- [ ] **Step 4: Run Composer + OpenCodeControls + App tests**; expect PASS.
- [ ] **Step 5: Commit**.

---

### Task 6: Quote selection + draft restore wiring

**Files:**
- Create: `frontend/src/components/QuoteSelection.tsx` (or inline in `spike/AuiChatView.tsx` if smaller)
- Modify: `frontend/src/spike/AuiChatView.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/components/Composer.tsx`
- Test: `frontend/src/spike/AuiChatView.test.tsx`, `frontend/src/components/Composer.test.tsx`, `frontend/src/App.test.tsx`

**Interfaces:**
- `AuiChatView` prop `onQuote?: (text: string) => void`; when a non-empty selection lies inside the message viewport on mouseup, render floating button `aria-label="Quote selection"`; click calls `onQuote(selection.toString().trim())` and clears selection.
- App `handleQuote = (text) => handleDraftChange(draft.trim() ? draft + '\n\n> ' + text.replace(/\n/g, '\n> ') : '> ' + ...)` and focuses composer (`Composer` expose via prop `focusSignal?: number` or use `document.querySelector('[aria-label="Message draft"]')?.focus()` — prefer prop `focusRequest` increment).
- Draft restore: App passes `restoredDraft={activeThreadId !== null && drafts[String(activeThreadId)] ? drafts[String(activeThreadId)] : null}` keyed by thread; Composer dismisses and resets when thread/draft changes.

- [ ] **Step 1: Tests**: AuiChatView selects message text (mock `window.getSelection`), Quote button appears, click calls `onQuote`; Composer restoredDraft shows/hides; App quote action prepends `> ` to draft.
- [ ] **Step 2: Run tests**; expect fail.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run focused tests**; expect PASS.
- [ ] **Step 5: Commit**.

---

### Task 7: App context wiring + final verification

**Files:**
- Modify: `frontend/src/hooks/useChat.ts` (expose `contextTokens: number | null` from `getOpenCodeState`)
- Modify: `frontend/src/App.tsx` (store `contextWindow` via `onModelWindowChange`; pass `contextUsage` to Composer; reset on thread switch)
- Test: `frontend/src/App.test.tsx`, `frontend/src/hooks/useChat` tests if present

**Interfaces:**
- `UseChatResult.contextTokens: number | null`; `load()` sets from `state.contextTokens ?? null`, clears on thread switch.
- App: `const [contextWindow, setContextWindow] = useState<number | null>(null)`; pass `onModelWindowChange={setContextWindow}` to `OpenCodeControls`; `contextUsage={engine === 'opencode' ? { used: chat.contextTokens ?? 0, limit: contextWindow } : undefined}`.

- [ ] **Step 1: Tests**: mocked state returns `contextTokens: 1200` and models `contextWindow: 128000`; composer context ring shows percentage; switching thread clears.
- [ ] **Step 2: Run focused tests**; expect fail.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Full verification**:
  - `cd frontend && npx vitest run` (full suite)
  - `npx tsc --noEmit`
  - `npm run build`
  - `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_opencode.py -q`
- [ ] **Step 5: Restart backend `:8000` from worktree and confirm `:5173` serves; manual check thread 225** (composer rail, Enhance, model/agent pills, `/` menu, context ring, Stop in bar).
- [ ] **Step 6: Commit**.
