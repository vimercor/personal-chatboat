# Personal Chatbot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a single-user chatbot with a calm ChatGPT-style chat, working Enhance and redo, and easy local agents with system prompts.

**Architecture:** React/Vite/TS/Tailwind front end talking to a Python FastAPI backend that streams OpenRouter responses over SSE using six AG-UI-named events. SQLite stores agents, threads, and messages; the key stays backend-only.

**Tech Stack:** Python ≥ 3.12 + uv, FastAPI, httpx, pytest; Node ≥ 20, React 19, Vite, TypeScript, Tailwind 4, Vitest, @testing-library/react.

**Spec:** `docs/superpowers/specs/2026-11-19-personal-chatbot-design.md`

## Global Constraints
- Python ≥ 3.12 with uv; Node ≥ 20 with npm.
- `OPENROUTER_API_KEY` is backend-only, never sent to the browser.
- `DEFAULT_MODEL` and `ENHANCE_MODEL` env vars; model IDs validated as `provider/model`.
- SSE events: `RUN_STARTED`, `TEXT_MESSAGE_START`, `TEXT_MESSAGE_CONTENT`, `TEXT_MESSAGE_END`, `RUN_FINISHED`, `RUN_ERROR`; fields `runId`, `threadId`, `messageId`, `delta`.
- Default agent named "Assistant" seeded on first launch.
- No live OpenRouter calls in tests — fake provider only.
- All palette/spacing tokens in one CSS file.
- Single user, no auth.

## Review Focus
1. Abort mid-content → partial message persisted as `interrupted`, survives reload — test in Task 5.
2. Enhance with empty/pending draft → no POST, button disabled — test in Task 8.
3. Deleting an agent referenced by a thread → clear error, no dangling `agent_id` — test in Task 2.
4. Redo on the last assistant message → no duplicate user message, exactly one reply — test in Task 6.
5. Provider errors mid-stream → `RUN_ERROR`, no "complete" partial, UI shows inline error — tests in Tasks 5 and 9.

## Reference implementation
Read `/home/vito/code/notetaker` for patterns and tests only — never copy its layout or palette:
- Task 1: `backend/app/core/config.py`, `backend/app/core/db.py`, `backend/app/main.py`
- Task 2: `backend/app/schemas/agent.py`, `backend/app/services/agent_service.py`, `backend/app/repositories/agent_repository.py`, `backend/app/api/v1/endpoints/agents.py`
- Task 3: `backend/app/repositories/chat_repository.py`
- Task 4: `backend/app/providers/base.py`, `backend/app/services/enhance_service.py`, `backend/app/api/v1/endpoints/enhance.py`, `frontend/src/api/chat.ts`
- Task 5: `backend/app/services/chat_service.py` (cancellation/finalization, agent system prompt), `backend/app/api/v1/endpoints/conversations.py` (SSE framing, validation before stream)
- Task 6: `backend/app/repositories/chat_repository.py`
- Task 7: `frontend/src/api/chat.ts`, `frontend/src/index.css`
- Task 8: `frontend/src/components/chat/ChatComposer.tsx`, `frontend/src/components/chat/ChatComposer.test.tsx`
- Task 9: `frontend/src/components/chat/ChatPanel.tsx`
- Task 10: `backend/app/api/v1/endpoints/agents.py`

---

### Task 1: Backend foundation — config, DB, schema, seed

**Files:** Create `backend/pyproject.toml`, `backend/.env.example`, `backend/app/{__init__,config,db,main}.py`, `backend/tests/test_db.py`

**Interfaces:** Produces `settings` (attrs: `openrouter_api_key`, `default_model`, `enhance_model`, `database_path`), `init_db(path: Path) -> None`, `get_db()` FastAPI dependency yielding a `sqlite3.Connection` with `row_factory = sqlite3.Row`.

- [ ] **Step 1:** Write failing test `test_schema_created_and_default_agent_seeded` asserting tables `agents`, `threads`, `messages` exist and one agent named "Assistant" with a non-empty `system_prompt` is present.
- [ ] **Step 2:** Run `cd backend && pytest tests/test_db.py -v`; expect FAIL (module missing).
- [ ] **Step 3:** Implement `config.py`, `db.py` (CREATE TABLE IF NOT EXISTS + seed), and a minimal `main.py` with `FastAPI()` and health route.
- [ ] **Step 4:** Run the test again; expect PASS.
- [ ] **Step 5:** Commit `feat: backend foundation with schema and default agent`.

### Task 2: Agents CRUD + delete guard

**Files:** Create `backend/app/models.py`, `backend/app/services/agents.py`, `backend/app/api/agents.py`, `backend/tests/test_agents.py`

**Interfaces:** Consumes `get_db`. Produces `AgentCreate(name, system_prompt, model, temperature)`, `AgentUpdate`, `Agent`; functions `list_agents(conn) -> list[Agent]`, `create_agent(conn, data) -> Agent`, `update_agent(conn, id, data) -> Agent`, `delete_agent(conn, id) -> None` raising `AgentInUseError`; routes `GET/POST /api/agents`, `PUT/DELETE /api/agents/{agent_id}`.

- [ ] **Step 1:** Write failing tests: `test_create_and_list_agent`, `test_update_system_prompt`, `test_delete_agent_in_use_returns_error` (create agent + thread, assert `AgentInUseError`/409 and agent still present), `test_invalid_model_id_rejected` (assert 422 for a model without `provider/model`).
- [ ] **Step 2:** Run `pytest tests/test_agents.py -v`; expect FAIL.
- [ ] **Step 3:** Implement schemas, service functions, and routes.
- [ ] **Step 4:** Run tests; expect PASS.
- [ ] **Step 5:** Commit `feat: agent CRUD with in-use delete guard`.

### Task 3: Threads API + message history

**Files:** Create `backend/app/services/threads.py`, `backend/app/api/threads.py`, `backend/tests/test_threads.py`

**Interfaces:** Consumes `get_db`. Produces `Thread(id, agent_id, title)`, `Message(id, thread_id, role, content, status)`; functions `create_thread(conn, agent_id) -> Thread`, `list_threads(conn) -> list[Thread]`, `get_messages(conn, thread_id) -> list[Message]`, `rewind(conn, thread_id, assistant_message_id) -> str` (deletes target and all later messages, returns preceding user text); routes `GET/POST /api/threads`, `GET /api/threads/{thread_id}/messages`.

- [ ] **Step 1:** Write failing tests: `test_create_thread_uses_agent`, `test_list_threads`, `test_get_messages_ordered`, `test_rewind_removes_target_and_later_and_returns_user_text`.
- [ ] **Step 2:** Run `pytest tests/test_threads.py -v`; expect FAIL.
- [ ] **Step 3:** Implement service and routes.
- [ ] **Step 4:** Run tests; expect PASS.
- [ ] **Step 5:** Commit `feat: threads API and message history`.

### Task 4: OpenRouter provider + Enhance endpoint

**Files:** Create `backend/app/providers/openrouter.py`, `backend/app/api/enhance.py`, `backend/tests/conftest.py` (fake provider override), `backend/tests/test_provider.py`, `backend/tests/test_enhance.py`

**Interfaces:** Produces `stream_chat(messages: list[dict[str, str]], model: str) -> AsyncIterator[str]`, `enhance_text(text: str, model: str) -> str`, route `POST /api/enhance {text} -> {text}`.

- [ ] **Step 1:** Write failing tests: `test_stream_chat_yields_deltas` (mock httpx SSE lines), `test_enhance_text_uses_enhance_model` (assert fake provider received `ENHANCE_MODEL`), `test_enhance_empty_text_returns_400`.
- [ ] **Step 2:** Run `pytest tests/test_provider.py tests/test_enhance.py -v`; expect FAIL.
- [ ] **Step 3:** Implement httpx streaming provider and enhance route; register fake provider override in `conftest.py`.
- [ ] **Step 4:** Run tests; expect PASS.
- [ ] **Step 5:** Commit `feat: OpenRouter streaming provider and enhance endpoint`.

### Task 5: Chat run — SSE events + persistence + abort/error

**Files:** Create `backend/app/services/chat.py`, `backend/app/api/chat.py`, `backend/tests/test_chat.py`

**Interfaces:** Consumes `stream_chat`, `get_db`. Produces `stream_run(conn, thread_id: int, user_text: str) -> AsyncIterator[dict]`, route `POST /api/chat {thread_id, text}` returning `StreamingResponse` with `media_type="text/event-stream"`.

- [ ] **Step 1:** Write failing tests: `test_event_order_and_fields` (assert `RUN_STARTED` → `TEXT_MESSAGE_START` → `TEXT_MESSAGE_CONTENT` with `delta` → `TEXT_MESSAGE_END` → `RUN_FINISHED`, correct `runId`/`threadId`/`messageId`), `test_message_persisted_as_complete`, `test_abort_mid_content_persists_interrupted_partial` (cancel generator after first delta, reload via `get_messages`), `test_provider_error_emits_run_error_and_no_complete_message`, `test_stale_streaming_marked_interrupted_on_startup`.
- [ ] **Step 2:** Run `pytest tests/test_chat.py -v`; expect FAIL.
- [ ] **Step 3:** Implement `stream_run`: insert user message, emit start, insert assistant row with status `streaming`, append deltas, finalize (`complete`) or mark `interrupted`/`failed`, emit finish/error. Validate before the stream starts. On startup, mark stale `streaming` rows `interrupted`.
- [ ] **Step 4:** Run tests; expect PASS.
- [ ] **Step 5:** Commit `feat: chat streaming with AG-UI events and persistence`.

### Task 6: Redo

**Files:** Modify `backend/app/services/chat.py`, `backend/app/api/chat.py`; create `backend/tests/test_redo.py`

**Interfaces:** Consumes `rewind`, `stream_run`. Produces `regenerate(conn, thread_id: int, assistant_message_id: int) -> AsyncIterator[dict]`, route `POST /api/chat/{assistant_message_id}/redo`.

- [ ] **Step 1:** Write failing tests: `test_redo_replays_user_text_and_replaces_reply` (assert original assistant message gone, exactly one new assistant message, user message count unchanged), `test_redo_on_last_message_works`, `test_redo_drops_messages_after_target`.
- [ ] **Step 2:** Run `pytest tests/test_redo.py -v`; expect FAIL.
- [ ] **Step 3:** Implement `regenerate` using `rewind` then `stream_run` with the returned user text.
- [ ] **Step 4:** Run tests; expect PASS.
- [ ] **Step 5:** Commit `feat: working redo via rewind and replay`.

### Task 7: Frontend foundation — scaffold, theme, types, API client

**Files:** Create `frontend/{package.json,vite.config.ts,index.html,tsconfig*.json}`, `frontend/src/{main.tsx,App.tsx,index.css,types.ts}`, `frontend/src/api/{client,chat,agents,threads}.ts`, `frontend/src/api/chat.test.ts`

**Interfaces:** Produces `Agent`, `Thread`, `Message`, `ChatEvent` types; `streamChat(threadId, text, signal) -> AsyncGenerator<ChatEvent>`, `redo(messageId, signal) -> AsyncGenerator<ChatEvent>`, `enhancePrompt(text) -> Promise<string>`; theme tokens in `index.css`.

- [ ] **Step 1:** Write failing test `test_stream_parser_yields_typed_events_including_error` feeding sample SSE lines.
- [ ] **Step 2:** Run `cd frontend && npm test`; expect FAIL.
- [ ] **Step 3:** Scaffold Vite/React/TS/Tailwind, define types, implement fetch/SSE client and API functions, put palette tokens in `index.css`.
- [ ] **Step 4:** Run `npm test` and `npm run build`; expect PASS.
- [ ] **Step 5:** Commit `feat: frontend scaffold, theme tokens, and typed API client`.

### Task 8: Composer with Enhance

**Files:** Create `frontend/src/components/Composer.tsx`, `frontend/src/components/Composer.test.tsx`

**Interfaces:** Consumes `enhancePrompt`. Produces `Composer({draft, onDraftChange, onSend, onEnhance, agent, onAgentClick, disabled})`.

- [ ] **Step 1:** Write failing tests: `test_enhance_replaces_draft`, `test_enhance_disabled_when_empty_and_while_pending`, `test_enhance_does_not_double_post`, `test_enhance_error_shown_inline`, `test_enhance_undo_restores_original`, `test_send_calls_on_send`.
- [ ] **Step 2:** Run `npm test -- Composer`; expect FAIL.
- [ ] **Step 3:** Implement Composer with sparkle Enhance button, undo, agent chip, send button.
- [ ] **Step 4:** Run tests; expect PASS.
- [ ] **Step 5:** Commit `feat: composer with working Enhance button`.

### Task 9: Chat view, message rows, and useChat stream/redo

**Files:** Create `frontend/src/hooks/useChat.ts`, `frontend/src/components/{ChatView,MessageRow}.tsx`, `frontend/src/hooks/useChat.test.tsx`, `frontend/src/components/MessageRow.test.tsx`

**Interfaces:** Consumes `streamChat`, `redo`. Produces `useChat(threadId) -> {messages, send, redoMessage, abort, isStreaming, error, load}`; `MessageRow({message, onRedo, canRedo})`.

- [ ] **Step 1:** Write failing tests: `test_stream_appends_and_finalizes_message`, `test_abort_marks_interrupted`, `test_provider_error_sets_inline_error`, `test_redo_button_calls_redoMessage`.
- [ ] **Step 2:** Run `npm test -- useChat MessageRow`; expect FAIL.
- [ ] **Step 3:** Implement hook and components with markdown rendering and hover redo icon.
- [ ] **Step 4:** Run tests; expect PASS.
- [ ] **Step 5:** Commit `feat: chat view with streaming, abort, and redo`.

### Task 10: Sidebar, agent chip, and agent modal

**Files:** Create `frontend/src/components/{Sidebar,AgentModal}.tsx`, tests for both

**Interfaces:** Consumes agent/thread API functions. Produces `Sidebar({threads, activeThreadId, agents, onSelectThread, onNewThread, onNewAgent, onEditAgent})`, `AgentModal({agent, onSave, onDelete, onClose})`.

- [ ] **Step 1:** Write failing tests: `test_agent_modal_saves_system_prompt`, `test_agent_modal_shows_delete_error_when_in_use`, `test_agent_chip_starts_new_thread_with_chosen_agent`.
- [ ] **Step 2:** Run `npm test -- Sidebar AgentModal`; expect FAIL.
- [ ] **Step 3:** Implement sidebar with date-grouped threads and Agents section, plus modal with Name/System prompt/Model/Temperature.
- [ ] **Step 4:** Run tests; expect PASS.
- [ ] **Step 5:** Commit `feat: sidebar, agent picker, and agent modal`.

### Task 11: App wiring, install/run docs, full verification

**Files:** Modify `frontend/src/App.tsx`; create `README.md`

**Interfaces:** Consumes all hooks/components above.

- [ ] **Step 1:** Write a smoke test asserting the composed app renders sidebar, chat view, and composer together.
- [ ] **Step 2:** Run `npm test -- App`; expect FAIL.
- [ ] **Step 3:** Wire App state (threads, active agent, modals) and write README with `uv`/`npm` install and run steps.
- [ ] **Step 4:** Run full verification: `cd backend && pytest && ruff check .`, then `cd frontend && npm test && npm run build`; expect all PASS.
- [ ] **Step 5:** Commit `feat: wire app and document local setup`.
