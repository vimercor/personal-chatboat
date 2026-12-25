# Personal Chatbot

A single-user, local-first chat app: streaming conversations with configurable
agents, backed by FastAPI + SQLite and a React 19 + Vite frontend.

## Features

- **Streaming chat** — assistant replies stream token-by-token (OpenRouter,
  AG-UI-style SSE events). Stop is supported client-side; interrupted replies
  are marked as such.
- **Enhance** — one-shot rewrite of your draft before sending (✦ Enhance in the
  composer), with undo. Enhance never sends the message.
- **Redo** — regenerate the most recent assistant reply (redo replaces the
  tail of the conversation).
- **Agents** — create/edit/delete assistants with their own system prompt,
  model, and temperature. Deleting an agent that is in use is blocked (409).
- **OpenCode agents** — four editable copies (`ask-chat`, `plan-chat`,
  `build-chat`, `review-chat`) of your OpenCode agents, hidden from the TUI.
  Edit prompt, model, reasoning variant, and permission rules in **Settings →
  OpenCode agents**. Model variants are selectable per session too.
- **Projects & sessions** — the left rail lists projects (real folders). The
  home view is a searchable, date-grouped session list; **Add project** and the
  folder picker can browse allowed roots and create folders. Local chats and
  agents live under **Settings**.
- **Code pane** — OpenCode threads get a read-only IDE-style pane beside the
  chat: workspace file tree, filename quick-open, tabs, and a line-numbered
  viewer. The pane resizes, can move left or right of the chat, and remembers
  its width, order, open tabs, and open/closed state across reloads. Local
  chats have no workspace, so they show no Editor button. A `⎇` button lists
  the workspace's git changes and opens a unified diff per file against `HEAD`
  (read-only; no staging).

## Install (Ubuntu)

The packaged app has its own guide: **[docs/installation.md](docs/installation.md)**.
It installs as a per-user service and runs at `http://chatbot.localhost:8080`
(change `APP_PORT` / `PUBLIC_URL` in `~/.config/personal-chatbot/env` to move it).
The rest of this README describes running from a source checkout.

## Prerequisites

- [uv](https://docs.astral.sh/uv/) (Python backend)
- Node ≥ 20 with npm (frontend)

## Environment setup

The backend reads its `.env` from the **repository root** (not from
`backend/`), so copy the example there:

```sh
cp backend/.env.example .env
```

Then edit `.env`:

| Variable              | Purpose                                                        |
| --------------------- | -------------------------------------------------------------- |
| `OPENROUTER_API_KEY`  | Your OpenRouter key — backend only, never exposed to the browser |
| `DEFAULT_MODEL`       | Chat model, OpenRouter `provider/model` form (e.g. `openai/gpt-4o-mini`) |
| `ENHANCE_MODEL`       | Model used for the Enhance rewrite (`provider/model`)          |
| `DATABASE_PATH`       | SQLite file path (default `./app.sqlite3`)                     |
| `OPENCODE_WORKSPACE`  | Default folder for new OpenCode sessions; always allowed      |
| `OPENCODE_ALLOWED_ROOTS` | Folders the picker may browse, `:`-separated (default `~`)  |
| `OPENCODE_AGENTS_DIR` | Where the editable `*-chat.md` agents live (default `~/.config/opencode/agents`) |

The Enhance model and instruction are editable at runtime in **Settings →
Enhance** (stored in SQLite; no restart needed). Until you save overrides there,
the model comes from `ENHANCE_MODEL` and the instruction is the built-in default.

**The key becomes database state on first run.** The first-run wizard (or any
save in **Settings → Provider**) stores `OPENROUTER_API_KEY` in SQLite and copies
it into `~/.config/personal-chatbot/opencode.env`, then restarts
`opencode.service` and waits for it to answer. From then on the stored value
wins over `.env`: editing `.env` later changes nothing, and the dev backend does
not even re-read it (`--reload-dir app` only). To change the key, use
**Settings → Provider**. If a save reports that OpenCode did not reload, retry
once; if it persists, run `systemctl --user restart opencode.service`.

## Run the backend

```sh
cd backend
uv sync
uv run uvicorn app.main:app --reload --reload-dir app
```

Only `backend/app` is watched, so running tests or editing docs does not bounce
the backend mid-request.

The API is served on `http://localhost:8000`. On first launch the SQLite
database is created automatically and seeded with a default **Assistant**
agent.

To (re)create the four editable OpenCode agents from your live OpenCode
server, run once:

```sh
cd backend && uv run python scripts/seed_chat_agents.py
```

If a copy is deleted later, **Settings → OpenCode agents → Reset from
source** recreates it from the live source agent.

## Run the frontend

```sh
cd frontend
npm install
npm run dev
```

Open the printed URL (default `http://localhost:5173`). The Vite dev server
proxies `/api/*` to `http://localhost:8000` (see `frontend/vite.config.ts`),
so no CORS setup is needed — keep the backend running alongside it.

Or start both with one command from the repository root:

```sh
./scripts/dev.sh
```

It runs the backend with `--reload` and the frontend with `npm run dev`,
prefixes their output with `[backend]` / `[frontend]`, and stops both on
Ctrl-C. It runs `npm install` first if `frontend/node_modules` is missing.
It also makes sure the local OpenCode service is running (starting it if the
`opencode` CLI is available). Run `./scripts/dev.sh --check` to report
dependency and OpenCode health without starting any servers.

## API overview

| Method & path                                | Purpose                          |
| -------------------------------------------- | -------------------------------- |
| `GET/POST /api/agents`                       | List / create agents             |
| `PUT/DELETE /api/agents/{id}`                | Update / delete an agent         |
| `GET/POST /api/threads`                      | List / create threads            |
| `GET/POST /api/projects`                     | List / register projects (folders) |
| `GET/POST /api/opencode/folders`             | Browse / create folders in allowed roots |
| `GET /api/opencode/agents`                   | List editable OpenCode agents    |
| `GET/PUT /api/opencode/agents/{name}`        | Read / update one editable agent |
| `GET /api/opencode/workspace/listing`        | Full flat file listing for a thread's workspace |
| `GET /api/opencode/workspace/file`           | Read one text file (guarded, 512 KiB preview cap) |
| `GET /api/threads/{id}/messages`             | Messages in a thread             |
| `POST /api/enhance`                          | Prompt enhancement rewrite       |
| `GET/PUT /api/settings/enhance`              | Read / save Enhance model + instruction |
| `POST /api/chat`                             | Send a message (`{thread_id, text}`) — SSE stream |
| `POST /api/chat/{assistant_message_id}/redo` | Regenerate an assistant reply    |
| `GET /api/health`                            | Liveness check                   |

## Tests & checks

```sh
cd backend && uv run pytest && uv run ruff check .
cd frontend && npm test && npm run build
```
