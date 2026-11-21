# OpenCode dedicated chat agents — Design

## Intent / why

The personal chatbot's OpenCode experience should feel like working in OpenCode
directly — same plugins (SuperMemory, SuperPowers), same agent personas, output
streamed into the chat composer with ✦ Enhance. Today the chatbot hardcodes two
agents (`plan`, `build`) and offers no way to see or edit any agent's prompt,
model, variant, or permissions. This adds four editable, hidden copies of the
user's own agents, managed entirely from the chatbot.

## Goals

- Four selectable agents in the chatbot: `ask-chat`, `plan-chat`, `build-chat`,
  `review-chat`.
- Each is a separate Markdown agent file, editable from Settings: prompt, model,
  variant, permissions, description, steps.
- All four default to `openrouter/deepseek/deepseek-v4.1-flash-1017` with the
  variants below.
- Model variants are surfaced end-to-end (list, select, persist per session).
- The TUI's original `ask`/`plan`/`build`/`review` agents and `opencode.jsonc`
  remain byte-for-byte untouched.

## Non-goals

- No change to the OpenRouter (local chat) engine.
- No agent prompt changes to the originals; only copies are created.
- No temperature control: OpenCode V2 does not yet send agent `request.body`.
- No runtime agent creation/deletion API — names are fixed to the four copies.

## Agent matrix

Model: `openrouter/deepseek/deepseek-v4.1-flash-1017`.

| Source (untouched) | Copy | Variant | Posture |
| --- | --- | --- | --- |
| `ask` | `ask-chat` | `high` | read-only |
| `plan` | `plan-chat` | `high` | read-only |
| `build` | `build-chat` | `low` | full edit/shell |
| `review` | `review-chat` | `max` | read-only |

Default agent for new sessions: `ask-chat`.

The copies are `hidden: true` so OpenCode's own picker stays as it is; the
chatbot selects them by ID.

## Approaches

- A (chosen): one Markdown agent file per copy under
  `~/.config/opencode/agents/<name>-chat.md`. Frontmatter carries
  `description`, `mode: primary`, `hidden: true`, `model` (`provider/model#variant`)
  and `permissions`; the body is the system prompt. A one-time seed script reads
  each source agent from `GET /api/agent` and writes the copies. The backend
  reads/writes these files for the Settings panel.
- B (rejected): add `agents.*-chat` blocks to `opencode.jsonc`. Round-tripping a
  commented JSONC file risks disturbing the originals; rejected by the user's
  explicit concern.
- C (rejected): SQLite-only overrides with model passed per session. Cannot
  cover prompt or permissions (no per-session API), so it only half-solves the
  gap.

## Decided how

- Files live in the OpenCode agents directory, configurable via
  `OPENCODE_AGENTS_DIR` (default `~/.config/opencode/agents`).
- Seed is a script (`backend/scripts/seed_chat_agents.py`) run once; the app
  never writes user config on startup.
- Backend exposes `GET /api/opencode/agents` and `GET/PUT /api/opencode/agents/{name}`
  over a name whitelist of the four copies (path-traversal safe).
- `GET /api/opencode/models` now includes `variants`; model + variant are sent as
  `Model.Ref` (`{id, providerID, variant}`) on session create and model switch.
- Frontend Settings gains an "OpenCode agents" panel: pick an agent, edit prompt,
  model, variant, permissions rules, description, steps.
- The session composer's agent picker and model picker become dynamic (live
  agents, variant selector).

## Constraints

- Single user, local. No secrets leave the backend.
- Existing tests must keep passing except where the hardcoded agent list or
  model payload is asserted; those assertions move to the new contract.
- Verify with `uv run pytest && uv run ruff check .` and
  `npm test && npm run build`.

## What's left to the builder

Exact file/component decomposition, frontmatter serialization details, and test
fixtures for a temporary agents directory.
