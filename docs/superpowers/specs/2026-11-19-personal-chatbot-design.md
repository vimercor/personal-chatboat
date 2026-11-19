# Personal Chatbot — Design (v1)

## Intent / why
A simple personal chatbot for private, single-user use. The user liked the Enhance button in `notetaker` but disliked its palette/template layout, its broken redo, and its awkward agent story. This v1 is a fresh, small app with a calm classic-ChatGPT-style chat, working Enhance and redo, and an easy way to create and use agents. A later personalized version may add tool-using agents; v1 borrows AG-UI's event vocabulary so that growth needs no UI rewrite.

## Goals
- Clean, comfortable chat UI: one readable conversation column, neutral palette, persistent sidebar.
- Streaming chat against OpenRouter.
- Enhance: one-shot rewrite of the draft before sending.
- Redo: working regeneration of an assistant reply.
- Agents: create/edit/delete with system prompt and basic config; pick an agent per chat with minimal friction.
- Architecture that can grow into tool-using agents without changing the UI contract.

## Non-goals
- Multi-user accounts, auth, cloud hosting, billing.
- Notes vault, Markdown storage, and Course workspace from `notetaker`.
- Generative UI, human-in-the-loop, subagents, shared state (deferred).
- Local/on-device inference — OpenRouter calls are acceptable.

## Anti-goals
- Recreating `notetaker`'s palette/template look.
- Adopting CopilotKit / the AG-UI SDK in v1.
- Any placeholder or non-functional control, especially redo.

## Constraints
- Single user, private, runs on your machine.
- OpenRouter key on the backend via env var, never in the browser.
- Palette and spacing centralized in one theme file so the UI is easy to restyle.

## Approaches
- A (chosen): Fresh small app — React + Vite + TS + Tailwind, thin backend, agents as local records, AG-UI-style events borrowed conceptually. You own the plumbing.
- B (rejected): AG-UI + CopilotKit now — too much machinery for one person.
- C (rejected): Fork `notetaker` — inherits the disliked layout and unwanted features.

## Decided how
- Frontend: React 19 + Vite + TypeScript + Tailwind 4; `react-markdown` + `remark-gfm` for replies.
- Backend: Python + FastAPI + `httpx` streaming from OpenRouter. SQLite file for threads, messages, agents.
- Schema: `Agent(id, name, system_prompt, model, temperature, created_at)`; `Thread(id, agent_id, title, created_at)`; `Message(id, thread_id, role, content, created_at, status = complete|interrupted)`.
- Seed: one default "Assistant" agent with a simple system prompt, so the app is usable on first launch.
- API: `GET/POST/PUT/DELETE /api/agents`; `GET/POST /api/threads`; `POST /api/chat` (thread_id, text, regenerate_from) streaming SSE; `POST /api/enhance` (text → rewritten text).
- Streaming: six AG-UI-named events — `RUN_STARTED`, `TEXT_MESSAGE_START`, `TEXT_MESSAGE_CONTENT`, `TEXT_MESSAGE_END`, `RUN_FINISHED`, `RUN_ERROR` — with fields `runId`, `threadId`, `messageId`, `delta`. Client aborts via `AbortController`.
- Persistence: message row inserted at `TEXT_MESSAGE_START`, appended on `TEXT_MESSAGE_CONTENT`, finalized at `TEXT_MESSAGE_END`; on abort, partial content kept with `status=interrupted`.
- Redo: keyed by assistant message ID. Deletes that message and everything after it, re-runs the preceding user text, and the new reply replaces the old one (no branches).
- Agent attachment: fixed per thread. The composer chip shows the active agent; clicking it starts a new thread with the agent you pick.
- Enhance: one-shot call using `ENHANCE_MODEL`, instruction "rewrite into a clearer, fuller question, keeping intent"; replaces the draft; disabled when empty/pending; inline error on failure.
- Models: `DEFAULT_MODEL` and `ENHANCE_MODEL` env vars; model IDs validated as `provider/model` format.
- Agent deletion: blocked while any thread references it, with a clear message.
- UI: left sidebar (~240px) with New chat, date-grouped threads, Agents section with "+ New agent"; centered column (~720px); composer with Enhance sparkle, agent chip, send; hover redo on assistant messages. Agent modal: Name, System prompt, Model, Temperature.
- Theme: warm off-white background, light gray sidebar, dark charcoal text, one subtle accent; all tokens in one CSS file. Dark mode deferred.
- Security: key backend-only; no tool execution in v1.
- Tests: Vitest for Enhance/redo/agent components; pytest with a fake provider for endpoints — no live API calls in tests.

## What's left to the builder
Exact component/file breakdown and folder layout; concrete route shapes and error copy; schema setup/migrations; local install and run instructions.
