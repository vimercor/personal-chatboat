# OpenCode integration notes (verified 2026-11-20)

Read-only inspection of the local OpenCode 2.3.0 installation and a live
end-to-end spike. Everything below was executed against the running service,
not inferred from docs.

## Environment

| Item | Value |
| --- | --- |
| Binary | `/home/vito/.opencode/bin/opencode` |
| Version | `2.3.0` (API v2, explicitly experimental) |
| Service | `http://127.0.0.1:49374` (PID in `service.json`) |
| Auth | HTTP Basic, user `opencode`, password from `~/.local/state/opencode/service.json` |
| Registration | `~/.local/state/opencode/service.json` (`id`, `version`, `url`, `pid`, `password`) |
| Config | `~/.config/opencode/opencode.jsonc` + 4 merged sources |
| Local spec | `GET /openapi.json` — 139 paths, 515 schemas, 170 operations |
| Logs | `~/.local/share/opencode/log/opencode.log` |

The port is assigned at service start. Always read `service.json`; never
hardcode the URL.

## Verified contract

All calls below succeeded live. Responses are wrapped in `{"data": ...}`.

### Sessions

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| `GET` | `/api/info` | — | version, pid, urls, capabilities |
| `POST` | `/api/session` | `{title, agent, location: {directory}, permissions: []}` | `Session.Info` |
| `GET` | `/api/session/{id}/message` | — | transcript array |
| `POST` | `/api/session/{id}/prompt` | `{text}` | — |
| `POST` | `/api/session/{id}/interrupt` | — | — |
| `DELETE` | `/api/session/{id}` | — | `204` |

### Permissions

| Method | Path | Body |
| --- | --- | --- |
| `GET` | `/api/session/{id}/permission` | — |
| `POST` | `/api/session/{id}/permission/{requestID}/reply` | `{decision: "once" \| "always" \| "reject"}` |

A session created with `permissions: [{action: "shell", resource: "*", effect: "ask"}]`
emits `permission.asked`; replying `reject` produces `permission.replied`,
`session.tool.failed`, `session.execution.interrupted`.

### Event stream

`GET /api/event?types=a&types=b` — **repeated params only**. A comma-separated
list returns `400 Expected "..."`. The stream is global and live-only; filter
every event by `data.sessionID`. Heartbeats are `: heartbeat` comment lines.
A `server.connected` event arrives first.

Verified payloads:

| Event | `data` fields |
| --- | --- |
| `session.execution.started` | `sessionID` |
| `session.text.started` | `sessionID`, `assistantMessageID`, `ordinal` |
| `session.text.delta` | `sessionID`, `assistantMessageID`, `ordinal`, `delta` |
| `session.text.ended` | `sessionID`, `assistantMessageID`, `ordinal`, `text`, `native` |
| `session.execution.succeeded` | `sessionID` |
| `session.execution.failed` | `sessionID`, `error` |
| `session.execution.interrupted` | `sessionID`, `reason` |
| `session.tool.called` | `sessionID`, `assistantMessageID`, `id`, `input`, `executed`, `native` |
| `session.tool.success` | `sessionID`, `assistantMessageID`, `id`, `content`, `metadata`, `executed`, `native` |
| `session.tool.failed` | `sessionID`, `assistantMessageID`, `id`, `error`, `content`, `metadata`, `executed`, `native` |
| `permission.asked` | `id`, `sessionID`, `action`, `resources`, `save`, `metadata`, `source`, `message` |
| `permission.replied` | `sessionID`, `requestID`, `reply` |
| `session.idle` | `sessionID` |

### Transcript shape

`GET /api/session/{id}/message` returns, newest first:

- `{id, type: "idle", outcome, time}` — one per completed run
- `{id, type: "assistant", agent, model, content: [...], cost, tokens, finish, time}`
- `{id, type: "user", text, time}`
- `{id, type: "synthetic", text, time}` — injected system reminders

Assistant `content` entries are `{type: "reasoning" | "text" | "tool", ...}`.

## Mapping to the chat app's events

| OpenCode | App event |
| --- | --- |
| `session.execution.started` | `RUN_STARTED` |
| `session.text.started` | `TEXT_MESSAGE_START` |
| `session.text.delta` | `TEXT_MESSAGE_CONTENT` |
| `session.text.ended` | finalize text (`text` is authoritative) |
| `session.execution.succeeded` | `TEXT_MESSAGE_END` + `RUN_FINISHED` |
| `session.execution.failed` | `RUN_ERROR` |
| `session.execution.interrupted` | interrupted completion |
| `permission.asked` | `PERMISSION_REQUEST` (new) |
| `permission.replied` | `PERMISSION_RESOLVED` (new) |
| `session.tool.*` | `TOOL_CALL_START` / `TOOL_CALL_END` (new) |
| `session.idle` | fallback completion |

## Behavioral gotchas

1. **Subscribe before prompting.** The stream is live-only; events between
   prompt and subscription are lost. Reconcile with the transcript endpoint
   after a reconnect.
2. **`session.text.ended` carries the full text.** Use it to correct
   accumulated deltas; deltas alone are not authoritative.
3. **Interrupt ordering:** `session.text.ended` (partial text) fires *before*
   `session.execution.interrupted`. Persist the partial as `interrupted`.
4. **Tool calls can auto-execute.** With no `ask` rule, `build` ran a shell
   command without a permission event (`executed: false` in `tool.called`).
   Force the permission round-trip with an explicit `ask` ruleset.
5. **`plan` is read-only** and injects a plan-mode reminder as a synthetic
   message. Good first integration target.
6. **Model IDs are `provider/model`.** The `plan` agent ran on
   `opencode/nemotron-3.5-super-vl-free`.
7. **One server, many clients.** The TUI shares this service and its sessions.
   Use `--standalone` or a dedicated server for isolation.

## Spike

`backend/scripts/opencode_spike.py` creates a session in
`/tmp/opencode/chat-sandbox`, subscribes, prompts, prints events, and deletes
the session:

```bash
cd backend
uv run python scripts/opencode_spike.py --agent plan --prompt "Reply with exactly: hello"
```

Exit code 0 when text was received. `--keep-session` leaves the session for
transcript inspection.

## Integration plan

1. **Phase 0 (done):** spike proves auth, session create, event parsing,
   permission reply, interrupt, transcript, delete.
2. **Phase 1:** backend adapter — OpenCode client, one event bus with
   per-session queues, `opencode_threads` / `opencode_messages` tables, chat
   branch in `services/chat.py`, `plan` agent, text streaming + stop. Hide
   redo/edit/fork for OpenCode threads.
3. **Phase 2:** permission cards and tool-call cards; `build` agent with
   explicit rules and workspace selection.
4. **Phase 3:** revert/fork/delete/redo, slash commands, skills, agent/model
   switching, usage/cost.

Security: password stays backend-side; bind to localhost; sandbox workspace;
read-only agent first; pass per-session permission rulesets.
