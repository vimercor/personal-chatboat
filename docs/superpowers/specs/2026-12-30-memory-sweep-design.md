# Memory sweep

Date: 2026-12-30. Status: proposed. Builds on
`2026-12-29-memory-tool-design.md` (tool, stores, budgets) and
`2026-12-29-proactive-memory-design.md` (proactive saving, self-model). This
document adds the layer those two deliberately left out: a review pass that
reads a finished conversation and updates memory even when the in-turn model
did not save.

## Why

The in-turn rule is a decision the model makes mid-conversation, and it
declines. In thread 203 the user described the actual problem — *"create a
split function in c with a double pointer array and find a single pointer str
to a substring"* — and `MEMORY.md` stayed empty. Thread 204 then asked *"what
is my problem with c"* and got *"I can't know that yet — I don't have the
details of the project you're on."* The guidance was fixed (`6840c8a`) and the
same exchange now saves on a copy, but the fix is still a prompt the model may
ignore on a given turn.

Hermes Agent does not rely on that decision. Its end-of-session memory
extraction runs wherever a session ends — turn, eviction, shutdown — reviewing
the finished conversation rather than asking the live model to notice. This
app has no session end: threads go idle. The equivalent is a lazy sweep before
a thread's next run, the same point `sweep_notes` already uses.

## Approaches

1. **Lazy pre-run sweep.** Chosen. Mirrors `session_notes.sweep_notes`: one
   auxiliary call per idle thread, not per turn; a failure is logged and never
   blocks a turn; no new lifecycle hook and no frontend change.
2. **Post-turn background call.** Rejected. One provider request per turn, and
   the turn is still streaming when it would have to run.
3. **Session-end hook.** Rejected. There is no session end to hang it on;
   threads go idle, they do not close.
4. **Guidance only.** Already failed on the user's own transcript, which is
   what prompted this document.

## Decisions

- **Trigger.** At the start of `stream_run`, after `sweep_notes` and before
  `_provider_messages`, so a note the sweep writes is already in this turn's
  system prompt. Wrapped like the note sweep: it never stops the turn.
- **One thread per sweep** (`SWEEP_LIMIT = 1`), most recently active first
  (highest message id), so the thread the user just left is swept before older
  ones. A backlog drains one thread per run.
- **Eligible threads only:** the agent is not `system` and has a non-empty
  `memory_key`. System agents have no store, and an agent without a key has
  nowhere to write.
- **Incremental.** A new `threads.memory_swept_message_id` column (additive,
  default `0`) records the newest message the sweep has seen. Only complete
  `user` and `assistant` messages with a higher id are read. `context`
  briefings and `streaming` rows never are — a briefing is machine-generated
  and must not be summarized as something the conversation said.
- **Bounded.** At most `SWEEP_TRANSCRIPT_LIMIT = 40` messages, each truncated
  to `SWEEP_MESSAGE_CHARS = 4000` characters. A longer backlog is read in
  chunks across sweeps; nothing is skipped.
- **One auxiliary call** through `openrouter.complete`, with
  `app_settings.get_compaction_model(conn)` and the same key the note sweep
  uses. No new setting.
- **Both stores.** The reply carries `{"user": [...], "memory": [...]}`, each a
  list of the tool's own operations (`add`, `patch`, `remove`). Each list is
  applied by calling the existing `memory` tool (`memory_tool.execute`), so
  seeding, header refresh, strict UTF-8, duplicate rejection, entry caps,
  all-or-nothing batches and overflow-as-error are the ones already tested —
  the sweep adds no second write path.
- **Overflow drops that target's batch** and logs it; the other target still
  applies; the run continues. Nothing is ever truncated.
- **Advance rule.** A provider failure (network, timeout, 5xx) leaves the
  marker, so the next sweep retries. An unusable reply, or a batch the tool
  rejects, is logged and the marker advances: retrying the same input with the
  same model would produce the same result, and leaving it pending would cost
  a call on every run forever — the bug the note sweep still has.
- **No guessing.** The sweep is told to save only what the conversation
  states: no diagnoses, and no recording the assistant's own suggestions as
  facts about the person.

## Non-goals

- No new store, no new setting, no frontend change, no approval gate.
- No change to the in-turn guidance, the tool schema, budgets, truncation or
  overflow semantics.
- No `PROJECT.md` writes (still read-only in this phase).
- No per-turn call and no background task.

## Changes

1. `backend/app/db.py`: `memory_swept_message_id INTEGER NOT NULL DEFAULT 0`
   in the `threads` table and in `_migrate`.
2. `backend/app/services/memory_sweep.py` (new): `SWEEP_LIMIT`,
   `SWEEP_TRANSCRIPT_LIMIT`, `SWEEP_MESSAGE_CHARS`, `SWEEP_INSTRUCTION`,
   `pending_threads`, `mark_swept`, `sweep_memory`.
3. `backend/app/services/chat.py`: call `sweep_memory` in `stream_run`.
4. Tests pin the contract.

### The sweep instruction

> You are reviewing a finished conversation to update the assistant's memory.
> Reply with JSON only, no prose and no code fences, shaped exactly like
> `{"user": [...], "memory": [...]}`. Each list holds operations on one store:
> `{"action": "add", "content": "..."}` adds a line,
> `{"action": "patch", "old_text": "...", "content": "..."}` replaces the part
> of one line that contains `old_text`, and
> `{"action": "remove", "old_text": "..."}` deletes the line that contains it.
> Use an empty list when a store needs nothing.
>
> `user` is what is true about the person: who they are, the people in their
> life, health, goals, preferences, how they like to be spoken to. Write it in
> the third person. `memory` is the assistant's own notes: what works with this
> person, what to avoid, their current circumstances dated like
> `2026-12-29: ...`, and the technical ground they share — the project, its
> conventions, the problem they are on, what they tried and what fixed it.
> Write it in the first person.
>
> Save only what the conversation states. Do not guess, do not diagnose, and
> do not record the assistant's own suggestions as facts about the person. Do
> not add a line that is already in the store; patch or remove the existing one
> instead. Replace a circumstance when it changes and remove it once it stops
> being true. Skip one-off questions and trivia. If a store is close to its
> budget, prefer patching or removing over adding.

### The prompt

One system message carrying the instruction, then one user message:

```
USER.md (1400 characters max):
<the store's text, or "(empty)">

MEMORY.md (2200 characters max):
<the store's text, or "(empty)">

Conversation:
user: ...
assistant: ...
```

The budgets in the header are read from `agent_memory.get_budgets`, not
hard-coded, so a settings change is reflected.

## Risks

- **The 2200-character `MEMORY.md` budget.** A sweep batch that overflows is
  dropped, so the note is lost until the model consolidates. The instruction
  asks for patch/remove when near budget, and the log line names the store and
  the tool's error. Raising the budget stays a settings row.
- **Latency.** One extra call before the first token on a run that has unswept
  content, bounded to one thread. A run with nothing new costs nothing.
- **Two runs in parallel** can sweep the same thread and write twice; the last
  write wins and both advance the marker. Single-user app; accepted, in the
  same parked family as the other concurrency minors.
- **Wrong facts.** A sweep that saves something wrong about the user is worse
  than a missing note. The instruction forbids guesses, and the in-turn
  correction path still patches what it wrote.
- **Cross-agent writes.** The sweep writes to the agent of the swept thread,
  which may not be the agent of the current run. Intended — each agent's
  memory stays current — and the reason the pending query filters by agent
  eligibility.

## Verification

- Tests: the column exists on a fresh database and is added to a legacy one;
  the pending query picks the most recently active eligible thread and skips
  system, key-less and already-swept ones; the sweep writes both stores,
  patches an existing line, drops an overflowing target while applying the
  other, advances on a malformed reply, leaves the marker on a provider
  failure, never sends `context` rows, caps the transcript, and makes no second
  call for an already-swept thread; `stream_run` still answers when the sweep
  raises, and a note written by the sweep appears in the same turn's system
  prompt.
- Live check on a copy of the user's database: describe the split-function
  problem in one thread, open a new chat, ask *"what is my problem with c"* —
  the new chat must answer from the note the sweep wrote, with no in-turn save.
