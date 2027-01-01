# Suggestions Model Setting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Settings option to choose the OpenRouter model used for follow-up suggestions (Auto by default) and make suggestion requests end with the instruction as the final user message so models return JSON reliably.

**Architecture:** Persist a local `suggestions_model` app setting with a small GET/PUT settings API; `suggestions._model_for_thread` checks it before the existing agent/compaction fallback; `generate` sends the recent transcript followed by the instruction as a final user turn. The Settings view gets a `SuggestionsModelSettings` dropdown modeled on `CompactionModelSettings`, using the OpenRouter `/api/models` catalog.

**Tech Stack:** FastAPI + sqlite3 + pytest; React 19 + TypeScript + Vitest/Testing Library; CSS-variable Tailwind utilities.

**Spec:** `docs/superpowers/specs/2027-01-01-suggestions-model-design.md`

## Global Constraints

- Colors only from CSS variables (`frontend/src/lib/noRawColors.test.ts` stays green); no raw Tailwind palette classes.
- No new dependencies.
- Legacy `VITE_AUI_CHAT` off path and `VITE_AUI_CHAT=true` path both keep working (this change is view-independent).
- Rewrite replaced tests to cover the new contract; never delete coverage.
- Do not merge or push; branch stays `feat/elements-phase-b`. Commit each task on the branch.
- TDD: failing test first, then minimal implementation, then focused + full checks.
- Full frontend verification: `cd frontend && npx vitest run && VITE_AUI_CHAT=true npx vitest run && npx tsc --noEmit && npm run build`.
- Full backend verification: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest -q`.

## Review Focus

- A saved `suggestions_model` must win over both the agent model and the compaction model; Auto keeps the existing precedence (usable agent model, else compaction).
- `opencode/*` must be rejected by the PUT endpoint (422, nothing persisted) and ignored even if present in storage.
- `PUT ""` must be allowed and mean Auto.
- The suggestion request must keep the newest 6 complete user/assistant messages (1500-char cap) and end with the instruction as a `user` message — no leading system message.
- Settings dropdown must have an explicit Auto option (empty value), save empty values, and show load/save errors like the compaction setting.

---

### Task 1: Backend — suggestions model setting, resolution, prompt order

**Files:**
- Modify: `backend/app/services/app_settings.py`
- Modify: `backend/app/api/settings.py`
- Modify: `backend/app/services/suggestions.py`
- Tests: `backend/tests/test_settings.py`, `backend/tests/test_suggestions.py`

**Interfaces:**
- Produces in `app_settings.py`:
  - `SUGGESTIONS_MODEL_KEY = "suggestions_model"`
  - `get_suggestions_model(conn: sqlite3.Connection) -> str` (returns `""` when unset)
  - `set_suggestions_model(conn: sqlite3.Connection, model: str) -> str` (upsert + commit, returns model)
- Produces API: `GET /api/settings/suggestions/model` -> `{"model": str}`; `PUT /api/settings/suggestions/model` body `{"model": str}` -> `{"model": str}`; non-empty validated with `validate_model_id(model, field="model")` (422 on ValueError); `opencode/*` rejected with 422; local persistence only (no OpenCode call).
- Changes in `suggestions.py`: `_model_for_thread` returns the configured setting when non-empty and not starting with `opencode/`; otherwise existing agent-model/compaction fallback. `generate` builds `messages = [*transcript, {"role": "user", "content": SUGGESTION_PROMPT}]` (no system message).

- [ ] **Step 1: Write failing backend tests**

In `backend/tests/test_settings.py` (reuse `client`/`db_path`/`_rows` fixtures):
- `test_get_suggestions_model_defaults_empty`: GET returns `{"model": ""}`, no `suggestions_model` row.
- `test_put_then_get_suggestions_model_round_trip`: PUT `{"model": "openai/gpt-4o-mini"}` -> 200 `{"model": "openai/gpt-4o-mini"}`, GET matches, `_rows(db_path)` includes `("suggestions_model", "openai/gpt-4o-mini")`.
- `test_put_empty_suggestions_model_means_auto`: PUT `{"model": ""}` -> 200 `{"model": ""}`, row is `("suggestions_model", "")`.
- `test_put_invalid_suggestions_model_422_persists_nothing`: PUT `{"model": "no-slash"}` -> 422 and no `suggestions_model` row.
- `test_put_opencode_suggestions_model_422_persists_nothing`: PUT `{"model": "opencode/agent"}` and `{"model": "opencode/deepseek-v4.1-flash-free"}` (parametrized) -> 422, detail mentions OpenRouter, nothing persisted.

In `backend/tests/test_suggestions.py`:
- `test_generate_prefers_configured_suggestions_model`: agent model `test/thread-model`, compaction `test/compaction-model`, `app_settings.set_suggestions_model(conn, "test/configured-model")`; assert provider called with `test/configured-model`.
- `test_generate_ignores_opencode_suggestions_model_setting`: set `suggestions_model` to `opencode/agent` directly in DB (bypassing API), assert call uses the usable agent model (or compaction when agent is `opencode/*`).
- Update `test_generate_captures_messages_model_and_key_and_orders_context` expected messages: transcript entries as today, then final `{"role": "user", "content": SUGGESTION_PROMPT}` (no leading system entry).
- Update `test_post_suggestions_returns_generated_list`: assert `calls[0]["messages"][-1] == {"role": "user", "content": SUGGESTION_PROMPT}` and `calls[0]["messages"][0]["role"] == "user"`.
- Keep `test_prompt_contract_mentions_json_cap_and_length` unchanged.

- [ ] **Step 2: Run focused tests to verify RED**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_settings.py tests/test_suggestions.py -q`
Expected: new tests fail (404 on new endpoints, wrong model/messages).

- [ ] **Step 3: Implement** the app settings key/getter/setter, the GET/PUT endpoints (place next to the compaction model section in `backend/app/api/settings.py`), the `_model_for_thread` override, and the final-user instruction message list.

- [ ] **Step 4: Run focused tests, full backend suite, ruff on changed files**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_settings.py tests/test_suggestions.py -q && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest -q`
Run ruff on changed files only. Expected: all pass (baseline 746 passed, 3 pre-existing warnings).

- [ ] **Step 5: Commit** `feat: add configurable suggestions model and harden suggestion prompt`

---

### Task 2: Frontend — SuggestionsModelSettings in Settings

**Files:**
- Modify: `frontend/src/api/settings.ts`
- Create: `frontend/src/components/SuggestionsModelSettings.tsx`, `frontend/src/components/SuggestionsModelSettings.test.tsx`
- Modify: `frontend/src/components/SettingsView.tsx`, `frontend/src/components/SettingsView.test.tsx`

**Interfaces:**
- Consumes: `GET/PUT /api/settings/suggestions/model` from Task 1; existing `listModels()` from `frontend/src/api/models.ts`.
- Produces in `frontend/src/api/settings.ts`:
  - `getSuggestionsModel(): Promise<{ model: string }>` -> `getJSON('/api/settings/suggestions/model')`
  - `updateSuggestionsModel(model: string): Promise<{ model: string }>` -> `putJSON('/api/settings/suggestions/model', { model })`
- Produces `SuggestionsModelSettings` component (no props), modeled on `CompactionModelSettings`: loads model + `listModels`; `<select>` with first option value `""` label `Auto (agent model, else compaction model)` and model options `{name} ({id})`; when catalog unavailable falls back to text input placeholder `provider/model (empty = auto)`; Save button (disabled while saving, label `Saving…`), `Saved` status, error alert; short hint: suggestions model applies only to follow-up prompts, Auto uses the agent model when usable otherwise the compaction model, OpenRouter models only.
- `SettingsView` renders `<Section title="Follow-up suggestions"><SuggestionsModelSettings /></Section>` after the Compaction section.

- [ ] **Step 1: Write failing tests**

`SuggestionsModelSettings.test.tsx` mirroring `CompactionModelSettings.test.tsx` (mock `../api/settings` getSuggestionsModel/updateSuggestionsModel and `../api/models` listModels):
- loads saved model into dropdown;
- empty value selects the Auto option and the label matches;
- falls back to text input with placeholder `/provider\/model/` when catalog fails;
- saves a selected model via `updateSuggestionsModel('openai/gpt-4')` and shows `Saved`;
- saves empty selection via `updateSuggestionsModel('')` (Auto);
- shows error when saving fails;
- shows load error when fetch fails.
Update `SettingsView.test.tsx`: mock `./SuggestionsModelSettings` with `data-testid="suggestions-model-settings"`; assert it renders and the `Follow-up suggestions` heading exists (keep existing assertions).

- [ ] **Step 2: Run focused tests to verify RED**

Run: `cd frontend && npx vitest run src/components/SuggestionsModelSettings.test.tsx src/components/SettingsView.test.tsx`
Expected: new tests fail (module missing / mocked API missing).

- [ ] **Step 3: Implement** the API helpers, component, and SettingsView section.

- [ ] **Step 4: Run focused tests, then full frontend suite**

Run: `cd frontend && npx vitest run && VITE_AUI_CHAT=true npx vitest run && npx tsc --noEmit && npm run build`
Expected: all pass (baseline 1147 tests both modes, build ok with pre-existing chunk warning).

- [ ] **Step 5: Commit** `feat: add suggestions model setting to settings view`

---

### Task 3: Verification, review, and dev restart

- [ ] Full verification: frontend both modes/tsc/build, backend full suite, `git diff --check`, no dependency manifest diff vs `master`.
- [ ] Review changed commits against the spec and Review Focus; fix findings with focused tests/commits.
- [ ] Restart dev backend from worktree (same env/log as before) so `/api/settings/suggestions/model` is live; verify GET/PUT round trip and that thread 233 returns suggestions.
- [ ] Report to user for final re-test; wait for explicit confirmation before `git checkout master && git merge --ff-only feat/elements-phase-b`.
