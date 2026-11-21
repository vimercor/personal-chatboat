# OpenCode Dedicated Chat Agents — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Four editable, hidden OpenCode agents managed from the chatbot, with end-to-end model variant support.

**Architecture:** Markdown agent files under `~/.config/opencode/agents/*-chat.md` are the source of truth. A seed script copies each source agent from the live OpenCode API; a backend service parses/writes them; new API routes expose them; a Settings panel edits them. Models carry a `#variant` selector.

**Tech Stack:** Python 3.12 / FastAPI / httpx / PyYAML; React 19 / Vite / TypeScript / Vitest.

**Spec:** `docs/superpowers/specs/2026-11-21-opencode-dedicated-agents.md`

## Global Constraints

- Model for all copies: `openrouter/deepseek/deepseek-v4.1-flash-1017`.
- Variants: ask-chat `high`, plan-chat `high`, build-chat `low`, review-chat `max`.
- Copies are `hidden: true`; originals and `opencode.jsonc` untouched.
- Default session agent: `ask-chat`.
- Name whitelist: exactly `ask-chat`, `plan-chat`, `build-chat`, `review-chat`.

## Review Focus

- A `PUT` for an unknown/`..` agent name must 404 without touching disk.
- A model/variant that the catalog does not offer must 400, not corrupt the file.
- Model IDs whose `modelID` itself contains `/` (OpenRouter) must split correctly.
- Reading a missing or malformed agent file must degrade gracefully (empty/404), not crash the server.
- Switching model in a session must preserve the agent and persist `provider/model#variant`.

---

### Task 1: Seed the four agent files

**Files:**
- Create: `backend/app/services/agent_config.py`
- Create: `backend/scripts/seed_chat_agents.py`
- Test: `backend/tests/test_agent_config.py`
- Modify: `backend/pyproject.toml` (add `pyyaml`)

**Interfaces:**
- Produces: `CHAT_AGENTS: dict[str, str]` (name → variant); `DEFAULT_CHAT_AGENT = "ask-chat"`; `CHAT_MODEL`; `agents_dir() -> Path`; `agent_path(name) -> Path`; `read_agent(name) -> dict | None`; `write_agent(name, data) -> dict`; `parse_agent_text(text) -> (dict, str)`; `render_agent_text(data, system) -> str`.
- `read_agent` returns `{name, description, mode, hidden, model, variant, permissions, steps, system}` or `None`.
- `write_agent` accepts the same shape and returns the parsed result.

- [ ] **Step 1: Write failing tests** for `parse_agent_text` round-trip, `write_agent`/`read_agent` round-trip in a tmp dir, rejecting an unknown name, and preserving the system body verbatim.
- [ ] **Step 2: Run tests, expect failure (module missing).**
- [ ] **Step 3: Implement `agent_config.py`.** Frontmatter split on leading `---` fences; `yaml.safe_load`; write `model: provider/model#variant`.
- [ ] **Step 4: Implement the seed script.** Fetch `GET /api/agent`, for each source write `<name>-chat.md` unless present, forcing model/variant/hidden/mode.
- [ ] **Step 5: Run the seed script against the live server; verify `/api/agent` lists the four copies and that originals are unchanged.**
- [ ] **Step 6: Run pytest + ruff; commit.**

### Task 2: Provider — agents, variants, model refs

**Files:**
- Modify: `backend/app/providers/opencode.py`
- Modify: `backend/app/services/opencode_threads.py`
- Modify: `backend/app/api/opencode.py`
- Test: `backend/tests/test_opencode.py`

**Interfaces:**
- Add `list_agents() -> list[dict]` (unwraps `data`).
- `create_session(..., model: dict | None = None)` forwards `model`.
- `_model_ref` includes `#variant`.
- `_split_model("provider/model#variant") -> (provider, model_id, variant | None)`.
- `list_models` response adds `variants: list[str]`.

- [ ] **Step 1: Tests** — `list_agents` unwraps; `create_session` forwards a model ref; `_split_model` handles multi-slash + variant; models endpoint returns variants.
- [ ] **Step 2: Run, expect failures.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass; run pytest + ruff; commit.**

### Task 3: Backend per-agent endpoints + dynamic config

**Files:**
- Modify: `backend/app/api/opencode.py`
- Modify: `backend/app/services/opencode_threads.py` (agent validation via whitelist)
- Test: `backend/tests/test_opencode.py`

**Interfaces:**
- `GET /api/opencode/config` → `agents` = names present on disk among the whitelist.
- `GET /api/opencode/agents` → `{agents: [agent, ...]}`.
- `GET /api/opencode/agents/{name}` → agent or 404.
- `PUT /api/opencode/agents/{name}` body `{description?, system?, model, variant?, permissions?, steps?}` → saved agent; 400 on unknown model/variant; 404 on unknown name.

- [ ] **Step 1: Tests** for list/get/put round-trip, 404 unknown name, 400 bad variant, config reflecting disk.
- [ ] **Step 2: Run, expect failures.**
- [ ] **Step 3: Implement, using a temp agents dir fixture (`OPENCODE_AGENTS_DIR` monkeypatched).**
- [ ] **Step 4: Run, expect pass; pytest + ruff; commit.**

### Task 4: Frontend dynamic pickers + settings panel

**Files:**
- Modify: `frontend/src/api/opencode.ts`
- Modify: `frontend/src/components/ChatView.tsx` (OpenCodeControls)
- Modify: `frontend/src/components/OpenCodeThreadModal.tsx`
- Create: `frontend/src/components/OpenCodeAgentPanel.tsx`
- Modify: `frontend/src/components/SettingsView.tsx`
- Modify: `frontend/src/App.tsx`
- Tests: `frontend/src/components/OpenCodeAgentPanel.test.tsx`, update `OpenCodeControls` + modal tests.

**Interfaces:**
- Types: `OpenCodeModel.variants: string[]`; `OpenCodeAgent`.
- API: `getOpenCodeAgents`, `getOpenCodeAgent(name)`, `updateOpenCodeAgent(name, input)`.
- `OpenCodeControls` offers a variant select; composes `model#variant`.
- `OpenCodeAgentPanel` lists the four agents, edits each field, saves via PUT.
- `SettingsView` renders the panel via a new `onAgentsSaved` callback chain.
- `OpenCodeThreadModal` defaults to `ask-chat`.

- [ ] **Step 1: Write failing Vitest tests** for the panel save and the variant composition.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement API + components.**
- [ ] **Step 4: Run `npm test` and `npm run build`; commit.**

### Task 5: End-to-end verification

- [ ] Restart backend; confirm `/api/opencode/config` lists the four `*-chat` agents and `/api/opencode/agents` returns parsed prompts.
- [ ] Create a session on `ask-chat`; confirm the remote session resolves `deepseek-v4.1-flash-1017#high`.
- [ ] Edit `build-chat` via PUT; confirm the file changes and `/api/agent` still lists it.
- [ ] Run `cd backend && uv run pytest && uv run ruff check .` and `cd frontend && npm test && npm run build`.
