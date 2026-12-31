# Elements Composer Follow-ups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the Phase A composer issues found in testing and add the missing Elements composer items: skill-with-text prompts, compacted context state, provider-grouped model menu with favorites + effort inside, readable slash/mention menus, prompt library, input history, and Settings-height bottom spacing.

**Architecture:** Backend adds skill text to the existing skill endpoint (using OpenCode `prompt` with `skills`) and a `contextCompacted` flag on thread state. Frontend upgrades `Composer` (`/` and `@` menus, input history, prompt library), `OpenCodeControls`/`PillMenu` (favorites, provider headings, filter, effort section), `ContextRing` (compacted state), and wires `App`/`useChat`/`api/opencode`.

**Tech Stack:** React 19, TypeScript, Vite, Tailwind v4 utilities with CSS-var colors, Vitest + Testing Library, FastAPI + pytest, SQLite.

**Spec:** `docs/superpowers/specs/2026-12-31-elements-composer-followups-design.md`

## Global Constraints

- Colors only from CSS variables (`noRawColors.test.ts` green); no raw Tailwind palette classes.
- No new dependencies.
- Keep all existing features and accessible names where possible; rewrite replaced-control tests, never delete tests.
- Legacy `ChatView` path must keep working (`VITE_AUI_CHAT` off); `Composer` is shared by both paths.
- Backend response additions must be optional/nullable so old clients are unaffected.
- Never commit to `main`/`master`.

## Review Focus

- `/skill-id text` sends exactly one prompt with `text` and `skills=[id]`; `/skill-id` alone still calls `invoke_skill`; an unknown leading `/name` stays prose.
- After Compact, a newer compaction than the newest assistant returns `contextTokens: null` + `contextCompacted: true`; a later assistant after the compaction returns its tokens and clears the flag; transcript failure returns null/false.
- Slash/mention arrow keys scroll the active option into view; when a workspace search returns no files the picker shows an empty state instead of staying hidden or stale.
- Favorite toggle neither closes the model menu nor switches the model; stored favorite ids absent from the current model list are ignored; filtering with no match shows an empty message.
- Prompt templates with unfilled variables cannot insert; inserting never sends; a template's variable is replaced everywhere it appears; corrupt localStorage is ignored.
- Input history is per-thread, caps at 50, collapses consecutive duplicates, does not recall mid-multiline editing, and menus take precedence over history keys.
- Legacy `VITE_AUI_CHAT` off still renders the composer and its sends/history work.

---

### Task 1: Backend — skill-with-text prompt + compacted context flag

**Files:**
- Modify: `backend/app/providers/opencode.py`
- Modify: `backend/app/api/opencode.py`
- Modify: `backend/app/services/opencode_chat.py`
- Modify: `backend/app/api/threads.py`
- Test: `backend/tests/test_opencode.py`

**Interfaces:**
- Consumes: existing `opencode.transcript(session_id)` (newest-first), `opencode.prompt(session_id, text)`, `opencode.invoke_skill(session_id, skill_id)`, `opencode_chat.stream_run(...)`, `opencode_chat.latest_context_tokens(session_id)`.
- Produces:
  - `opencode.prompt(session_id: str, text: str, *, skills: list[str] | None = None) -> None` — posts `{"text": text}` plus `"skills": skills` only when `skills` is non-empty.
  - `OpenCodeSkillRequest(skill_id: str, text: str = "")`.
  - `opencode_chat.stream_run(..., skill_id: str | None = None, skill_text: str = "")` — when `skill_id` is set and `skill_text.strip()` is non-empty, call `opencode.prompt(session_id, skill_text, skills=[skill_id])`; otherwise keep `opencode.invoke_skill(session_id, skill_id)`.
  - `opencode_chat.context_usage(session_id: str) -> dict[str, Any]` returning `{"tokens": int | None, "compacted": bool}`: scan `opencode.transcript(session_id)` newest-first; if a `type == "compaction"` item appears before any assistant item with a dict `tokens`, return `{"tokens": None, "compacted": True}`; on the first assistant item with a dict `tokens`, return `{"tokens": sum(input, cache.read, cache.write) via _token_count, "compacted": False}`; no assistant / `OpenCodeError` → `{"tokens": None, "compacted": False}`.
  - `opencode_chat.latest_context_tokens(session_id)` returns `(await context_usage(session_id))["tokens"]`.
  - `GET /api/threads/{id}/opencode` adds `"contextCompacted": bool`; `"contextTokens"` is `None` when compacted-awaiting-reply.
  - Test fixture `calls` in `backend/tests/test_opencode.py`: `fake_prompt(session_id, text, *, skills=None)` records `(session_id, text)` in `recorded["prompts"]` and `skills or []` in `recorded["prompt_skills"]`.

- [ ] **Step 1: Write failing backend tests** in `backend/tests/test_opencode.py`:

```python
def test_prompt_forwards_skills_when_given(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict = {}

    async def fake_request(method: str, path: str, **kwargs):
        captured.update(kwargs.get("json_body") or {})
        return {}

    monkeypatch.setattr(opencode, "_request", fake_request)
    asyncio.run(opencode.prompt("ses_test", "check this", skills=["review"]))
    assert captured == {"text": "check this", "skills": ["review"]}
    captured.clear()
    asyncio.run(opencode.prompt("ses_test", "hello"))
    assert captured == {"text": "hello"}


def test_skill_with_text_uses_one_prompt_with_skills(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Done"))
    )
    with client.stream(
        "POST",
        f"/api/opencode/chat/{thread['id']}/skill",
        json={"skill_id": "review", "text": "check this"},
    ) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())
    assert "event: RUN_FINISHED" in body
    assert calls["skills"] == []
    assert calls["prompts"] == [("ses_test", "check this")]
    assert calls["prompt_skills"] == [["review"]]


def test_latest_context_tokens_none_when_compaction_is_newer_than_assistant(
    client: TestClient, calls: dict
) -> None:
    calls["transcripts"]["ses_test"] = [
        {"type": "compaction", "id": "c1", "tokens": {"input": 999}},
        {"type": "assistant", "id": "m1", "tokens": {"input": 100}},
    ]
    result = asyncio.run(opencode_chat.context_usage("ses_test"))
    assert result == {"tokens": None, "compacted": True}
    assert asyncio.run(opencode_chat.latest_context_tokens("ses_test")) is None


def test_latest_context_tokens_reads_assistant_after_compaction(
    client: TestClient, calls: dict
) -> None:
    calls["transcripts"]["ses_test"] = [
        {"type": "assistant", "id": "m2", "tokens": {"input": 30}},
        {"type": "compaction", "id": "c1", "tokens": {"input": 999}},
        {"type": "assistant", "id": "m1", "tokens": {"input": 1000}},
    ]
    result = asyncio.run(opencode_chat.context_usage("ses_test"))
    assert result == {"tokens": 30, "compacted": False}


def test_state_reports_compacted_context_after_compaction(
    client: TestClient, calls: dict
) -> None:
    thread = _create_thread(client)
    calls["transcripts"]["ses_test"] = [
        {"type": "compaction", "id": "c1", "tokens": {"input": 999}},
        {"type": "assistant", "id": "m1", "tokens": {"input": 100}},
    ]
    body = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert body["contextTokens"] is None
    assert body["contextCompacted"] is True
```

Update existing tests in the same file:
- `test_state_exposes_context_tokens_from_latest_assistant` also asserts `body["contextCompacted"] is False`.
- `test_state_context_tokens_none_when_transcript_fails` also asserts `contextCompacted is False`.
- `test_state_runs_remote_lookups_concurrently` monkeypatches `opencode_chat.context_usage` (returning `{"tokens": 42, "compacted": False}` via `wait_for_both`) instead of `latest_context_tokens`, and asserts `body["contextCompacted"] is False`.
- `test_state_times_out_slow_remote_lookups` also asserts `body["contextCompacted"] is False`.
- `calls` fixture `fake_prompt` gains `skills=None` and records `prompt_skills` (add `"prompt_skills": []` to `recorded`).

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_opencode.py -q -k "skill_with_text or prompt_forwards or compaction_is_newer or assistant_after_compaction or compacted_context"`
Expected: FAIL (missing `skills` kwarg / `context_usage` / `contextCompacted`).

- [ ] **Step 3: Implement the backend changes**

- `backend/app/providers/opencode.py`: `prompt` as specified above.
- `backend/app/api/opencode.py`: `OpenCodeSkillRequest` adds `text: str = ""`; `run_skill` passes `skill_text=body.text` to `stream_run` (keep display `f"Skill: {skill_id}"`).
- `backend/app/services/opencode_chat.py`: add `context_usage`; make `latest_context_tokens` delegate to it; add `skill_text` branch in `stream_run`.
- `backend/app/api/threads.py`: replace the `latest_context_tokens()` gather entry with `context_usage()`; return `"contextTokens": context_tokens` (int or None) and `"contextCompacted": bool(compacted)`; treat non-dict/failed result as `{"tokens": None, "compacted": False}`.

- [ ] **Step 4: Run the backend file tests**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_opencode.py -q`
Expected: PASS (all).

- [ ] **Step 5: Commit**

```bash
git add backend/app/providers/opencode.py backend/app/api/opencode.py backend/app/services/opencode_chat.py backend/app/api/threads.py backend/tests/test_opencode.py
git commit -m "feat: send skill prompts with text and flag compacted context"
```

---

### Task 2: Model menu — provider headings, filter, favorites, effort section

**Files:**
- Create: `frontend/src/lib/favoriteModels.ts`
- Test: `frontend/src/lib/favoriteModels.test.ts`
- Modify: `frontend/src/components/ChatView.tsx`
- Test: `frontend/src/components/OpenCodeControls.test.tsx`

**Interfaces:**
- Consumes: existing `OpenCodeModel` (`id`, `name`, `providerID`, `modelID`, `status`, `contextWindow`, `variants`), `switchOpenCodeModel`, `.section-label` class and CSS vars.
- Produces:
  - `frontend/src/lib/favoriteModels.ts`:
    - `export const FAVORITE_MODELS_STORAGE_KEY = 'chatbot.favoriteModels'`
    - `readFavoriteModels(): string[]` (corrupt/missing/non-array → `[]`; filters to non-empty strings, unique)
    - `writeFavoriteModels(ids: string[]): void` (dedupes strings; removes key when empty)
    - `toggleFavoriteModel(ids: string[], id: string): string[]` (removes when present, appends when absent)
  - `PillMenuOption` gains optional `favorite?: boolean`, `onToggleFavorite?: () => void`, `onSelect?: () => void`.
  - `PillMenu` gains optional `searchable?: boolean`; when true renders `<input aria-label="Filter models" placeholder="Filter models…">` above `role="listbox"`; filters options case-insensitively on `label` and `value`; hides groups with zero matches; when no options match renders `No models match`; option click closes the menu and calls `option.onSelect?.()` when present else `onSelect(option.value)`; when `onToggleFavorite` is present renders a sibling star button (`aria-label` `Favorite <label>` / `Unfavorite <label>`, `aria-pressed`) that calls it without closing or selecting. Pass `onSearchChange?: (value: string) => void` (or expose the filter value) so `OpenCodeControls` can hide the Favorites group while a filter is non-empty.
  - `OpenCodeControls`:
    - provider heading labels via `providerLabel(providerID)` map `{ opencode: 'OpenCode', openrouter: 'OpenRouter', ollama: 'Ollama' }`, fallback capitalize first letter.
    - model menu `searchable`; groups order: effort section first, then Favorites (only non-empty and hidden while a filter is active), then ungrouped Default, then provider groups (current model order). Each model option has favorite state/toggle (`useState(() => readFavoriteModels())`).
    - effort section: label `Effort — ${selectedModel?.name ?? 'Default'}`, options `Default` (`variant === ''`) + `selectedModel.variants`; each uses `onSelect` closure calling `handleVariantChange(id)`; values `variant:__default` / `variant:${id}`.
    - remove the separate Variant pill and its `variantGroups`.

- [ ] **Step 1: Write failing tests**

`frontend/src/lib/favoriteModels.test.ts`:
```ts
import { beforeEach, describe, expect, it } from 'vitest'
import {
  FAVORITE_MODELS_STORAGE_KEY,
  readFavoriteModels,
  toggleFavoriteModel,
  writeFavoriteModels,
} from './favoriteModels'

beforeEach(() => localStorage.clear())

describe('favoriteModels', () => {
  it('reads empty for missing, corrupt, or non-array storage', () => {
    expect(readFavoriteModels()).toEqual([])
    localStorage.setItem(FAVORITE_MODELS_STORAGE_KEY, 'not json')
    expect(readFavoriteModels()).toEqual([])
    localStorage.setItem(FAVORITE_MODELS_STORAGE_KEY, '{"a":1}')
    expect(readFavoriteModels()).toEqual([])
  })

  it('writes deduped strings and removes the key when empty', () => {
    writeFavoriteModels(['a/b', 'a/b', 'c/d'])
    expect(readFavoriteModels()).toEqual(['a/b', 'c/d'])
    writeFavoriteModels([])
    expect(localStorage.getItem(FAVORITE_MODELS_STORAGE_KEY)).toBeNull()
  })

  it('toggles ids without mutating the input', () => {
    const start = ['a/b']
    expect(toggleFavoriteModel(start, 'c/d')).toEqual(['a/b', 'c/d'])
    expect(toggleFavoriteModel(start, 'a/b')).toEqual([])
    expect(start).toEqual(['a/b'])
  })
})
```

`frontend/src/components/OpenCodeControls.test.tsx` — rewrite/extend:
- Update provider heading expectations to `Openai` and `Anthropic` (display labels).
- Add `localStorage.clear()` to the existing `beforeEach` in this file.
- Add:
```ts
it('pins favorite models in a Favorites group and toggling the star keeps the menu open without switching', async () => {
  setup()
  const { menu } = await openMenu('OpenCode model')
  await userEvent.click(within(menu).getByLabelText('Favorite Claude Test'))
  expect(screen.getByRole('listbox')).toBeTruthy()
  expect(switchOpenCodeModel).not.toHaveBeenCalled()
  expect(screen.getByRole('heading', { name: 'Favorites' })).toBeTruthy()
  expect(screen.getAllByRole('option', { name: 'Claude Test' })).toHaveLength(2)
  await userEvent.click(screen.getAllByLabelText('Unfavorite Claude Test')[0])
  expect(screen.queryByRole('heading', { name: 'Favorites' })).toBeNull()
})

it('filters models by name and ignores unknown stored favorites', async () => {
  localStorage.setItem(
    'chatbot.favoriteModels',
    JSON.stringify(['anthropic/claude-test', 'rogue/missing']),
  )
  setup()
  await openMenu('OpenCode model')
  expect(screen.queryByText('rogue/missing')).toBeNull()
  expect(screen.getByRole('heading', { name: 'Favorites' })).toBeTruthy()
  await userEvent.type(screen.getByLabelText('Filter models'), 'claude')
  expect(screen.getByRole('heading', { name: 'Favorites' })).toBeNull()
  expect(screen.getByRole('option', { name: 'Claude Test' })).toBeTruthy()
  expect(screen.queryByRole('option', { name: 'GPT Test' })).toBeNull()
  await userEvent.clear(screen.getByLabelText('Filter models'))
  await userEvent.type(screen.getByLabelText('Filter models'), 'zzz')
  expect(screen.getByText('No models match')).toBeTruthy()
})
```
(Import `within` in `OpenCodeControls.test.tsx` if not already imported.)

it('opens effort inside the model menu and switches the variant', async () => {
  setup()
  const { trigger } = await openMenu('OpenCode model')
  expect(screen.getByRole('heading', { name: 'Effort — GPT Test' })).toBeTruthy()
  await waitFor(() =>
    expect(screen.getByRole('option', { name: 'high' }).getAttribute('aria-selected')).toBe('true'),
  )
  await userEvent.click(screen.getByRole('option', { name: 'low' }))
  await waitFor(() =>
    expect(switchOpenCodeModel).toHaveBeenCalledWith(9, 'openai/gpt-test#low'),
  )
  expect(screen.queryByRole('button', { name: 'OpenCode variant' })).toBeNull()
  await waitFor(() => expect(trigger.textContent).toContain('GPT Test'))
})
```
- Rewrite `syncs the variant after an agent switch` to open the model menu and assert option `low` is selected after switching to `build-chat`.
- Rewrite `test_variant_picker_switches_with_model` into the effort test above (delete the old variant pill query).
- Rewrite `disables every pill trigger while disabled` to only agent and model; assert no variant button.
- Rewrite `offers only the agent, model, and variant pills` to `offers only the agent and model pills; effort lives in the model menu`: assert agent + model buttons exist, `queryByRole('button', { name: 'OpenCode variant' })` is null, command/skill selects absent.
- Rewrite `restores the previous variant when the switch fails`: open model menu, click `low`, error shown; rename to `restores the previous effort when the switch fails`; reopen model menu and assert option `high` selected (or `aria-selected` true on high).

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd frontend && npx vitest run src/lib/favoriteModels.test.ts src/components/OpenCodeControls.test.tsx`
Expected: FAIL (missing module, missing favorites/filter/effort-in-menu).

- [ ] **Step 3: Implement**

- Add `favoriteModels.ts`.
- `ChatView.tsx`: extend `PillMenuOption`; add star row + `searchable` filter + `No models match`; use `onSelect` closures; export nothing new beyond types if needed. Keep `role="listbox"` on the inner options container with `aria-label={label}` so existing `getByRole('listbox', { name })` queries keep working. Place `onMouseDown={(event) => event.preventDefault()}` on the star button too so it does not blur/close.
- `OpenCodeControls`: favorites state + toggle, `providerLabel`, model groups order (effort, Favorites, Default, providers), remove variant pill.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd frontend && npx vitest run src/lib/favoriteModels.test.ts src/components/OpenCodeControls.test.tsx && npx tsc --noEmit`
Expected: PASS and no type errors.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/favoriteModels.ts frontend/src/lib/favoriteModels.test.ts frontend/src/components/ChatView.tsx frontend/src/components/OpenCodeControls.test.tsx
git commit -m "feat: group models by provider, add favorites and in-menu effort"
```

---

### Task 3: Slash/mention menus + skill-with-text send (frontend)

**Files:**
- Modify: `frontend/src/components/Composer.tsx`
- Test: `frontend/src/components/Composer.test.tsx`
- Modify: `frontend/src/api/opencode.ts`
- Modify: `frontend/src/hooks/useChat.ts`
- Test: `frontend/src/hooks/useChat.test.tsx`
- Modify: `frontend/src/App.tsx`
- Test: `frontend/src/App.test.tsx`

**Interfaces:**
- Consumes: Task 1's `POST /api/opencode/chat/{thread_id}/skill` body `{skill_id, text}`; existing `parseCommandDraft`, `opencodeCommands`, `opencodeSkills`, `composer` slash props, `runSkill`.
- Produces:
  - `ComposerProps`: remove `onRunSkill`; selecting any slash item (command or skill) calls `onDraftChange(\`/${item.name} \`)`, focuses the textarea, and moves the caret to the end so typing continues after the space.
  - Slash menu renders `role="group"` sections with `role="heading" aria-level={3}` labels `Commands` (kind `command`) and `Skills` (kind `skill`), preserving flat `slashFiltered` index order for keyboard navigation and `aria-label="Slash commands"` listbox.
  - Slash and mention option lists scroll the active option into view via an effect calling `element?.scrollIntoView?.({ block: 'nearest' })`; options carry `data-slash-index` / `data-mention-index`.
  - Mention menu shows `<p role="status">No workspace files found</p>` when a search resolves empty for the current `@` token; menu stays mounted while `mention !== null` and (`suggestions.length > 0` or search settled); Escape/`onBlur` closes; Enter/Tab only picks when suggestions exist.
  - `frontend/src/api/opencode.ts`: `parseSkillDraft(text: string, skills: { id: string }[]): { id: string; args: string } | null` (same leading-token regex as `parseCommandDraft`, matching `skill.id`); `runOpenCodeSkill(threadId: number, skillId: string, text = '', signal?: AbortSignal)` posts `{ skill_id: skillId, text }`.
  - `useChat.ts`: `runSkill: (skillId: string, text?: string) => Promise<void>`; optimistic content `text?.trim() ? \`/${skillId} ${text.trim()}\` : \`Skill: ${skillId}\``; calls `runOpenCodeSkill(threadId, skillId, text ?? '', controller.signal)`.
  - `App.tsx` `handleSend`: after `/compact` and `parseCommandDraft`, check `parseSkillDraft(text, opencodeSkills)`; if matched call `void chat.runSkill(parsed.id, parsed.args)` and return; add `opencodeSkills` to deps; remove `onRunSkill` prop passed to `Composer`.

- [ ] **Step 1: Write failing tests**

`Composer.test.tsx`:
- Replace `selecting a skill row calls onRunSkill with its id and clears the draft` with:
```ts
it('selecting a skill inserts /skill-id into the draft so text can follow', async () => {
  const onSend = vi.fn()
  render(<SlashHarness onSend={onSend} />)
  const textarea = screen.getByLabelText('Message draft')
  await userEvent.type(textarea, '/rev')
  await userEvent.click(await screen.findByText('/review'))
  expect((textarea as HTMLTextAreaElement).value).toBe('/review ')
  expect(onSend).not.toHaveBeenCalled()
  await userEvent.type(textarea, 'check this')
  expect((textarea as HTMLTextAreaElement).value).toBe('/review check this')
})
```
- Update `SlashHarness` to drop `onRunSkill` prop and the `onRunSkill?: ...` prop type.
- Add:
```ts
it('separates commands and skills with headings and navigates across groups', async () => {
  render(<SlashHarness onSend={vi.fn()} />)
  const textarea = screen.getByLabelText('Message draft')
  await userEvent.type(textarea, '/')
  const listbox = await screen.findByRole('listbox', { name: 'Slash commands' })
  expect(within(listbox).getByRole('heading', { name: 'Commands' })).toBeTruthy()
  expect(within(listbox).getByRole('heading', { name: 'Skills' })).toBeTruthy()
  await userEvent.keyboard('{ArrowDown}')
  await userEvent.keyboard('{Enter}')
  expect((textarea as HTMLTextAreaElement).value).toBe('/review ')
})

it('scrolls the active slash and mention option into view', async () => {
  const scrollIntoView = vi.fn()
  const original = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = scrollIntoView
  try {
    render(<SlashHarness onSend={vi.fn()} />)
    const textarea = screen.getByLabelText('Message draft')
    await userEvent.type(textarea, '/')
    await userEvent.keyboard('{ArrowDown}')
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
    scrollIntoView.mockClear()
    cleanup()
    render(<PickerHarness onSearchFiles={vi.fn().mockResolvedValue(['a.ts', 'b.ts'])} onSend={vi.fn()} />)
    const picker = screen.getByLabelText('Message draft')
    await userEvent.type(picker, '@')
    await screen.findByText('a.ts')
    await userEvent.keyboard('{ArrowDown}')
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
  } finally {
    HTMLElement.prototype.scrollIntoView = original
  }
})

it('shows an empty state when the workspace search returns no files', async () => {
  render(<PickerHarness onSearchFiles={vi.fn().mockResolvedValue([])} onSend={vi.fn()} />)
  const textarea = screen.getByLabelText('Message draft')
  await userEvent.type(textarea, 'see @')
  expect(await screen.findByText('No workspace files found')).toBeTruthy()
  expect(screen.queryByRole('option')).toBeNull()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByText('No workspace files found')).toBeNull()
  expect((textarea as HTMLTextAreaElement).value).toBe('see @')
})
```
(Import `within` and `waitFor` in `Composer.test.tsx` if not already imported.)

`frontend/src/api/opencode.ts` test? No separate test file; cover `parseSkillDraft` and `runOpenCodeSkill` in `App.test.tsx` (routing) and `useChat.test.tsx` (arguments). Add to App.test:
- Rewrite `offers OpenCode commands and skills in the slash menu and runs a skill`: after clicking `/review`, assert `textarea.value === '/review '` and `runOpenCodeSkill` not called; type `check this`; press Enter; wait for `runOpenCodeSkill` called with `(20, 'review', 'check this', expect.any(AbortSignal))`; `textarea.value === ''`.
- Add test `unknown slash text sends as prose` if not existing: type `/not-a-skill hello`, Enter → `streamOpenCodeChat` called (with thread id, text) and `runOpenCodeSkill` not called. (Check existing `streamOpenCodeChat` mock in App.test.)

`useChat.test.tsx`: update existing runSkill test args:
- Existing test `runSkill('review')` expects `runOpenCodeSkill` called with `(1, 'review', '', expect.anything())`. (Update signature.)
- Add test calling `runSkill('review', 'fix this')` and assert `(1, 'review', 'fix this', expect.anything())`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd frontend && npx vitest run src/components/Composer.test.tsx src/hooks/useChat.test.tsx src/App.test.tsx -t "skill|slash|mention|workspace"`
Expected: FAIL on new behavior.

- [ ] **Step 3: Implement**

As specified in Interfaces.

- [ ] **Step 4: Run focused tests**

Run: `cd frontend && npx vitest run src/components/Composer.test.tsx src/hooks/useChat.test.tsx src/App.test.tsx && npx tsc --noEmit`
Expected: PASS, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/Composer.tsx frontend/src/components/Composer.test.tsx frontend/src/api/opencode.ts frontend/src/hooks/useChat.ts frontend/src/hooks/useChat.test.tsx frontend/src/App.tsx frontend/src/App.test.tsx
git commit -m "feat: group slash menu, scroll menus, and send skill prompts with text"
```

---

### Task 4: Context ring compacted state (frontend)

**Files:**
- Modify: `frontend/src/api/opencode.ts`
- Modify: `frontend/src/hooks/useChat.ts`
- Test: `frontend/src/hooks/useChat.test.tsx`
- Modify: `frontend/src/components/ContextRing.tsx`
- Test: `frontend/src/components/ContextRing.test.tsx`
- Modify: `frontend/src/components/Composer.tsx`
- Test: `frontend/src/components/Composer.test.tsx`
- Modify: `frontend/src/App.tsx`
- Test: `frontend/src/App.test.tsx`
- Update `UseChatResult` fixtures where tsc requires: `frontend/src/components/ChatView.test.tsx`, `frontend/src/spike/AuiChatView.test.tsx`, `frontend/src/spike/projectToParts.test.ts`, `frontend/src/hooks/useChat.test.tsx`

**Interfaces:**
- Consumes: Task 1's `contextCompacted` field on `/api/threads/{id}/opencode`.
- Produces:
  - `OpenCodeState.contextCompacted?: boolean`.
  - `UseChatResult.contextCompacted: boolean`; loaded as `state.contextCompacted ?? false`; cleared to `false` on thread switch and on null-state/failed load (same stale-load guard as `contextTokens`).
  - `ContextRingProps.compacted?: boolean`; when true: trigger shows `Compacted` instead of percentage and draws no progress arc; panel shows `Compacted` and note `Context was compacted. Usage updates on the next reply.`, no headroom/segment bar, Compact button still rendered when `onCompact` provided; `danger` false.
  - `ComposerProps.contextUsage` adds `compacted?: boolean`, forwarded to `ContextRing`.
  - `App.tsx` `contextUsage` for opencode includes `compacted: chat.contextCompacted`.

- [ ] **Step 1: Write failing tests**

`ContextRing.test.tsx`:
```ts
it('shows Compacted without a percentage or arc and explains the next reply updates usage', async () => {
  const onCompact = vi.fn()
  render(<ContextRing used={12000} limit={100000} compacted onCompact={onCompact} />)
  const trigger = screen.getByRole('button', { name: 'Context usage' })
  expect(trigger.textContent).toContain('Compacted')
  expect(trigger.textContent).not.toContain('%')
  await userEvent.click(trigger)
  const panel = screen.getByRole('region', { name: 'Context breakdown' })
  expect(panel.textContent).toContain('Compacted')
  expect(panel.textContent).toContain('next reply')
  expect(panel.textContent).not.toContain('Headroom')
  expect(screen.getByRole('button', { name: 'Compact conversation' })).toBeTruthy()
})
```
`Composer.test.tsx`:
```ts
it('forwards compacted context usage to the context ring', async () => {
  setup({
    contextUsage: { used: 12000, limit: 100000, compacted: true },
  })
  const trigger = screen.getByRole('button', { name: 'Context usage' })
  expect(trigger.textContent).toContain('Compacted')
  expect(trigger.textContent).not.toContain('%')
})
```
`useChat.test.tsx`:
- Add test: mocked `getOpenCodeState` returns `{ ..., contextTokens: null, contextCompacted: true }` → `result.current.contextCompacted === true`; switching thread clears to `false`; a failed state load clears to `false` (mirror existing `contextTokens` test around line 684).
- Update the existing mocked state objects to include `contextCompacted: false` where relevant.

`App.test.tsx`:
- Add test: open an OpenCode thread whose state mock returns `{ contextTokens: null, contextCompacted: true }`; the context ring trigger shows `Compacted` and not `%`; selecting another thread clears it.
- Update `UseChatResult` fixture in App.test (`contextCompacted: false`) where needed.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd frontend && npx vitest run src/components/ContextRing.test.tsx src/components/Composer.test.tsx src/hooks/useChat.test.tsx src/App.test.tsx -t "compacted|Compacted"`
Expected: FAIL (missing prop/field).

- [ ] **Step 3: Implement**

As specified in Interfaces; update fixtures for the new required `UseChatResult.contextCompacted`.

- [ ] **Step 4: Run focused tests**

Run: `cd frontend && npx vitest run src/components/ContextRing.test.tsx src/components/Composer.test.tsx src/hooks/useChat.test.tsx src/App.test.tsx && npx tsc --noEmit`
Expected: PASS, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/api/opencode.ts frontend/src/hooks/useChat.ts frontend/src/hooks/useChat.test.tsx frontend/src/components/ContextRing.tsx frontend/src/components/ContextRing.test.tsx frontend/src/components/Composer.tsx frontend/src/components/Composer.test.tsx frontend/src/App.tsx frontend/src/App.test.tsx frontend/src/components/ChatView.test.tsx frontend/src/spike/AuiChatView.test.tsx frontend/src/spike/projectToParts.test.ts
git commit -m "feat: show Compacted context state until the next reply"
```

---

### Task 5: Input history + composer bottom spacing

**Files:**
- Create: `frontend/src/lib/inputHistory.ts`
- Test: `frontend/src/lib/inputHistory.test.ts`
- Modify: `frontend/src/components/Composer.tsx`
- Test: `frontend/src/components/Composer.test.tsx`
- Modify: `frontend/src/App.tsx`
- Test: `frontend/src/App.test.tsx`

**Interfaces:**
- Consumes: existing send path `handleSend(text)` in `App.tsx` (shared by AUI and legacy paths); `Composer` props.
- Produces:
  - `frontend/src/lib/inputHistory.ts`:
    - `export const INPUT_HISTORY_STORAGE_KEY = 'chatbot.inputHistory'`
    - `export const MAX_INPUT_HISTORY = 50`
    - `readInputHistory(threadId: number): string[]` (per-thread from JSON map `{ [threadId]: string[] }`; corrupt/missing → `[]`; filters non-empty strings)
    - `appendInputHistory(threadId: number, text: string): string[]` (trims; ignores empty; skips when equal to last entry; appends; keeps last 50; writes map; returns the thread's new list)
  - `ComposerProps.inputHistory?: string[]`.
  - `App.tsx`: state `inputHistory` synced to `activeThreadId` via `readInputHistory`, updated in `handleSend` via `appendInputHistory` before routing; passed as `inputHistory={inputHistory}` to `Composer`.
  - `App.tsx`: composer wrapper `pb-[var(--space-3)]` → `pb-[var(--space-6)]`.
  - `Composer`: history browsing state; ArrowUp on first line (caret before any `\n`, or draft empty) recalls previous entry (saving current draft first); ArrowDown while browsing on last line moves forward, and past the newest restores the saved draft; any user edit (`handleChange`) and `send()` reset browsing; slash/mention key handling takes precedence.

- [ ] **Step 1: Write failing tests**

`frontend/src/lib/inputHistory.test.ts`:
```ts
import { beforeEach, describe, expect, it } from 'vitest'
import {
  INPUT_HISTORY_STORAGE_KEY,
  MAX_INPUT_HISTORY,
  appendInputHistory,
  readInputHistory,
} from './inputHistory'

beforeEach(() => localStorage.clear())

describe('inputHistory', () => {
  it('keeps history per thread and collapses consecutive duplicates', () => {
    appendInputHistory(1, 'first')
    appendInputHistory(1, 'second')
    appendInputHistory(1, 'second')
    appendInputHistory(2, 'other')
    expect(readInputHistory(1)).toEqual(['first', 'second'])
    expect(readInputHistory(2)).toEqual(['other'])
  })

  it('caps at 50 entries keeping the newest', () => {
    for (let i = 0; i < 55; i++) appendInputHistory(1, `m${i}`)
    const history = readInputHistory(1)
    expect(history).toHaveLength(MAX_INPUT_HISTORY)
    expect(history[0]).toBe('m5')
    expect(history[49]).toBe('m54')
  })

  it('ignores empty text and corrupt storage', () => {
    appendInputHistory(1, '   ')
    expect(readInputHistory(1)).toEqual([])
    localStorage.setItem(INPUT_HISTORY_STORAGE_KEY, 'not json')
    expect(readInputHistory(1)).toEqual([])
    expect(appendInputHistory(1, 'ok')).toEqual(['ok'])
  })
})
```

`Composer.test.tsx` — add `describe('Composer input history')` with a harness passing `inputHistory`:
```ts
it('recalls previous drafts with ArrowUp and restores the saved draft with ArrowDown', async () => {
  render(<HistoryHarness history={['first', 'second']} />)
  const textarea = screen.getByLabelText('Message draft') as HTMLTextAreaElement
  await userEvent.type(textarea, 'draft')
  await userEvent.keyboard('{ArrowUp}')
  expect(textarea.value).toBe('second')
  await userEvent.keyboard('{ArrowUp}')
  expect(textarea.value).toBe('first')
  await userEvent.keyboard('{ArrowDown}')
  expect(textarea.value).toBe('second')
  await userEvent.keyboard('{ArrowDown}')
  expect(textarea.value).toBe('draft')
})

it('does not recall history when the caret is not on the first line and resets after typing', async () => {
  render(<HistoryHarness history={['older']} />)
  const textarea = screen.getByLabelText('Message draft') as HTMLTextAreaElement
  await userEvent.type(textarea, 'line1{Shift>}{Enter}{/Shift}line2')
  await userEvent.keyboard('{ArrowUp}')
  expect(textarea.value).toBe('line1\nline2')
  await userEvent.clear(textarea)
  await userEvent.keyboard('{ArrowUp}')
  expect(textarea.value).toBe('older')
  await userEvent.type(textarea, '!')
  expect(textarea.value).toBe('older!')
  await userEvent.keyboard('{ArrowUp}')
  expect(textarea.value).toBe('') // typing reset browsing? see impl note
})
```
Adjust the last assertion to match the implementation contract specified here: typing resets the history index to null, and the current draft is preserved. Implementer should make the test reflect: after typing, ArrowUp starts a fresh browse from the current draft text (saves current draft, recalls `'older'`), so assert `textarea.value === 'older'` is fine; keep behavior: typing resets `historyIndex` to null, so ArrowUp recalls newest entry and `historyDraft` becomes the just-typed draft. Write the test as:
```ts
  await userEvent.type(textarea, '!')
  await userEvent.keyboard('{ArrowUp}')
  expect(textarea.value).toBe('older')
  await userEvent.keyboard('{ArrowDown}')
  expect(textarea.value).toBe('older!')
```
```ts
it('lets the slash menu take precedence over history navigation', async () => {
  render(<HistoryHarness history={['older']} items={slashItems} />)
  const textarea = screen.getByLabelText('Message draft')
  await userEvent.type(textarea, '/')
  await screen.findByRole('listbox', { name: 'Slash commands' })
  await userEvent.keyboard('{ArrowDown}')
  expect((textarea as HTMLTextAreaElement).value).toBe('/')
})
```

`App.test.tsx`: add test that sending records input history for the thread and ArrowUp recalls it later (using the legacy composer path, which is the shared `Composer`):
```ts
it('records sent drafts in per-thread input history and recalls them with ArrowUp', async () => {
  ... open an opencode/local thread, type 'hello', press Enter (mock stream), then clear/blank composer, press ArrowUp, expect textarea value 'hello'
})
```
(Reuse existing mocks from `sending clears only the current draft` around line 1631.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd frontend && npx vitest run src/lib/inputHistory.test.ts src/components/Composer.test.tsx src/App.test.tsx -t "history|ArrowUp|spacing"`
Expected: FAIL (missing module/prop/behavior).

- [ ] **Step 3: Implement**

As specified. Notes:
- In `Composer.handleChange`, reset `historyIndex` to `null` after `onDraftChange(text)`.
- History key handling goes after slash/mention blocks in `handleKeyDown`, before the final Enter-to-send branch; call `event.preventDefault()` when it handles the key.
- `send()` also resets browsing state (`setHistoryIndex(null)`); the draft is already cleared by `onDraftChange('')`.
- `App.handleSend` records history once at the top: `if (activeThreadId !== null) setInputHistory(appendInputHistory(activeThreadId, text))`.
- `App` effect `useEffect(() => { setInputHistory(activeThreadId === null ? [] : readInputHistory(activeThreadId)) }, [activeThreadId])`; initial state after `activeThreadId` is derived.
- Change the padding class on the composer wrapper.

- [ ] **Step 4: Run focused tests**

Run: `cd frontend && npx vitest run src/lib/inputHistory.test.ts src/components/Composer.test.tsx src/App.test.tsx && npx tsc --noEmit`
Expected: PASS, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/inputHistory.ts frontend/src/lib/inputHistory.test.ts frontend/src/components/Composer.tsx frontend/src/components/Composer.test.tsx frontend/src/App.tsx frontend/src/App.test.tsx
git commit -m "feat: recall sent drafts with ArrowUp/Down and match Settings bottom gap"
```

---

### Task 6: Prompt library (local templates with variables)

**Files:**
- Create: `frontend/src/lib/promptLibrary.ts`
- Test: `frontend/src/lib/promptLibrary.test.ts`
- Modify: `frontend/src/components/Composer.tsx`
- Test: `frontend/src/components/Composer.test.tsx`

**Interfaces:**
- Consumes: `Composer`'s `draft`, `onDraftChange`, `textareaRef`, existing floating-menu styles/CSS vars, `icons.tsx` if an icon is used (no new deps).
- Produces:
  - `frontend/src/lib/promptLibrary.ts`:
    - `export const PROMPTS_STORAGE_KEY = 'chatbot.prompts'`
    - `export interface PromptTemplate { id: string; title: string; body: string }`
    - `readPrompts(): PromptTemplate[]` (corrupt/missing → `[]`; keeps entries with non-empty string id/title/body)
    - `writePrompts(prompts: PromptTemplate[]): void`
    - `upsertPrompt(prompts: PromptTemplate[], template: PromptTemplate): PromptTemplate[]`
    - `deletePrompt(prompts: PromptTemplate[], id: string): PromptTemplate[]`
    - `newPromptId(): string` (non-empty unique-ish string, e.g. `Date.now().toString(36)` + random suffix)
    - `extractTemplateVariables(body: string): string[]` — unique names in first-appearance order matching `/\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g`
    - `renderTemplate(body: string, values: Record<string, string>): string` — replaces every `{{name}}` (with optional inner spaces) with `values[name] ?? ''`
    - `applyPromptDraft(draft: string, rendered: string): string` — empty/whitespace draft → `rendered`; otherwise `${draft.trimEnd()}\n\n${rendered}`
  - `Composer` left rail: a `Prompts` button (`aria-label="Prompts"`) opening a floating menu above the rail with:
    - saved prompt rows (button label = title) with actions `Edit prompt <title>` and `Delete prompt <title>`;
    - a `Save current draft as prompt` section with a title input (`aria-label="Prompt title"`) and `Save` button, disabled when title or draft is blank;
    - choosing a variable-free template inserts via `applyPromptDraft` and closes the menu, focusing the textarea;
    - choosing a template with variables opens an inline form with one input per variable (`aria-label={`Value for ${name}`}`), `Insert prompt` disabled until all values are non-empty, `Cancel` returns to the list; inserting renders and applies the template, closes the menu, focuses the textarea;
    - editing an existing template loads its title/body into the save form (saving updates it by id); deleting removes it; menu closes on Escape and outside click.

- [ ] **Step 1: Write failing tests**

`frontend/src/lib/promptLibrary.test.ts`:
```ts
import { beforeEach, describe, expect, it } from 'vitest'
import {
  PROMPTS_STORAGE_KEY,
  applyPromptDraft,
  deletePrompt,
  extractTemplateVariables,
  readPrompts,
  renderTemplate,
  upsertPrompt,
  writePrompts,
} from './promptLibrary'

beforeEach(() => localStorage.clear())

describe('promptLibrary', () => {
  it('reads empty for missing or corrupt storage and writes round-trip', () => {
    expect(readPrompts()).toEqual([])
    localStorage.setItem(PROMPTS_STORAGE_KEY, 'not json')
    expect(readPrompts()).toEqual([])
    writePrompts([{ id: 'p1', title: 'Fix', body: 'Fix {{file}}' }])
    expect(readPrompts()).toEqual([{ id: 'p1', title: 'Fix', body: 'Fix {{file}}' }])
  })

  it('upserts by id and deletes by id', () => {
    let prompts = upsertPrompt([], { id: 'p1', title: 'A', body: 'A' })
    prompts = upsertPrompt(prompts, { id: 'p1', title: 'B', body: 'B' })
    expect(prompts).toEqual([{ id: 'p1', title: 'B', body: 'B' }])
    expect(deletePrompt(prompts, 'p1')).toEqual([])
  })

  it('extracts unique variables in order and renders every occurrence', () => {
    expect(extractTemplateVariables('Hi {{name}}, again {{ name }} and {{repo}}'))
      .toEqual(['name', 'repo'])
    expect(renderTemplate('Hi {{name}} {{name}} {{repo}}', { name: 'Ana', repo: 'app' }))
      .toBe('Hi Ana Ana app')
  })

  it('applies to empty drafts directly and appends to non-empty drafts', () => {
    expect(applyPromptDraft('', 'Hello')).toBe('Hello')
    expect(applyPromptDraft('  ', 'Hello')).toBe('Hello')
    expect(applyPromptDraft('existing\n', 'Hello')).toBe('existing\n\nHello')
  })
})
```

`Composer.test.tsx` — add `describe('Composer prompt library')`:
- Use `localStorage.clear()` in a `beforeEach` for that describe (or wrap/clear inside each test); render a harness with `draft`/`draft` state to observe insertion.
- Tests:
```ts
it('saves the current draft as a prompt and inserts it later', async () => {
  localStorage.clear()
  render(<PromptHarness initialDraft="Explain this code" />)
  await userEvent.click(screen.getByRole('button', { name: 'Prompts' }))
  await userEvent.type(screen.getByLabelText('Prompt title'), 'Explain')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(screen.getByRole('button', { name: 'Explain' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Explain' }))
  expect((screen.getByLabelText('Message draft') as HTMLTextAreaElement).value)
    .toBe('Explain this code\n\nExplain this code')
})

it('asks for variables before inserting and inserts nothing until all are filled', async () => {
  localStorage.clear()
  writePrompts([{ id: 'p1', title: 'Fix bug', body: 'Fix {{file}} in {{repo}}' }])
  const onSend = vi.fn()
  render(<PromptHarness onSend={onSend} />)
  await userEvent.click(screen.getByRole('button', { name: 'Prompts' }))
  await userEvent.click(screen.getByRole('button', { name: 'Fix bug' }))
  const insert = screen.getByRole('button', { name: 'Insert prompt' }) as HTMLButtonElement
  expect(insert.disabled).toBe(true)
  await userEvent.type(screen.getByLabelText('Value for file'), 'app.ts')
  expect(insert.disabled).toBe(true)
  await userEvent.type(screen.getByLabelText('Value for repo'), 'chatbot')
  expect(insert.disabled).toBe(false)
  await userEvent.click(insert)
  expect((screen.getByLabelText('Message draft') as HTMLTextAreaElement).value)
    .toBe('Fix app.ts in chatbot')
  expect(onSend).not.toHaveBeenCalled()
})

it('edits and deletes saved prompts and closes on Escape', async () => {
  localStorage.clear()
  writePrompts([{ id: 'p1', title: 'Old', body: 'Old body' }])
  render(<PromptHarness />)
  await userEvent.click(screen.getByRole('button', { name: 'Prompts' }))
  await userEvent.click(screen.getByRole('button', { name: 'Edit prompt Old' }))
  const title = screen.getByLabelText('Prompt title') as HTMLInputElement
  expect(title.value).toBe('Old')
  await userEvent.clear(title)
  await userEvent.type(title, 'New')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(screen.getByRole('button', { name: 'New' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Delete prompt New' }))
  expect(screen.queryByRole('button', { name: 'New' })).toBeNull()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByLabelText('Prompt title')).toBeNull()
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd frontend && npx vitest run src/lib/promptLibrary.test.ts src/components/Composer.test.tsx -t "prompt|Prompts|template"`
Expected: FAIL (missing module/UI).

- [ ] **Step 3: Implement**

As specified. Notes:
- Place the `Prompts` button + relative wrapper in the composer left rail (inside the left `div` that currently renders `{toolbar}`), before `{toolbar}`.
- Keep all colors via CSS variables and existing utility classes; no raw color utilities.
- Menu uses the same surface style as slash/mention menus (`--surface`, `--edge`, `--shadow`, radii, spacing vars); no new dependency.
- Do not send anything when inserting.
- Menu state resets on close; editing loads title/body into the form; saving via `upsertPrompt` persists with `writePrompts`.

- [ ] **Step 4: Run focused tests**

Run: `cd frontend && npx vitest run src/lib/promptLibrary.test.ts src/components/Composer.test.tsx src/lib/noRawColors.test.ts && npx tsc --noEmit`
Expected: PASS, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/promptLibrary.ts frontend/src/lib/promptLibrary.test.ts frontend/src/components/Composer.tsx frontend/src/components/Composer.test.tsx
git commit -m "feat: add local prompt library with variables to the composer"
```
