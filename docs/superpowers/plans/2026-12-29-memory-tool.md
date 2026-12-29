# Memory Tool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the model a `memory` tool so "yeah store it" writes `USER.md` / `MEMORY.md` instead of being refused.

**Architecture:** The provider starts yielding typed events (text or tool-call fragments) instead of strings; `stream_run` runs a bounded tool loop, executing a `memory` tool that applies Hermes-style `add`/`patch`/`remove` batches to the thread agent's memory files and never truncates. Budgets become per-file, counted in characters end to end.

**Tech Stack:** Python 3.14, FastAPI, sqlite3, httpx, pytest; React/Vitest untouched in phase 1.

**Spec:** `docs/superpowers/specs/2026-12-29-memory-tool-design.md`

## Global Constraints

- No schema change: no migration, no new table, no export/restore change.
- No frontend change in phase 1.
- Budgets are counted in **characters** everywhere: writer, reader, marker, header.
- Defaults: `memory_budget_user` = 1400, `memory_budget_memory` = 2200, `memory_budget_project` = 2048.
- `memory_budget_agent` is a fallback for `memory_budget_user` only.
- Tool rounds: at most **3** executions, then one request with tools withheld.
- `system=1` agents (OpenCode) get no tool, no guidance, no memory blocks.
- Empty `memory_key` means no tool and no guidance.
- Never truncate a write; overflow is an error naming the characters to free.
- Every commit stages by explicit path: `git commit -m "…" -- path…`.
- Backend suite must stay green (519 tests today); frontend untouched at 628/73.

## Review Focus

1. A model that emits a tool call with empty or unparsable `arguments` — the turn must return a readable tool error and still produce an answer, never crash the stream.
2. Two tool calls in one round (parallel calls) — both are executed and both results are returned, matched by `tool_call_id`.
3. An agent whose `memory_key` is `''` — the chat must work exactly as today, with no tool, no guidance text, and no error.
4. A provider 400 that does **not** mention tools (bad model, bad key) — must surface `RUN_ERROR`, not silently retry without tools.
5. Entries containing accents or emoji — the character budget and the truncation marker must agree, so a saved fact is never cut by the reader.

---

### Task 1: Character budgets, per file

**Files:**
- Modify: `backend/app/services/agent_memory.py`
- Modify: `backend/app/services/chat.py`
- Test: `backend/tests/test_agent_memory.py`, `backend/tests/test_briefing.py`

**Interfaces:**
- Consumes: nothing new.
- Produces:
  - `agent_memory.TRUNCATION_MARKER = "\n…[truncated at {budget} chars]"`
  - `agent_memory.read_memory(scope, data_dir, memory_key, filename, budget: int) -> str` — `budget` in characters.
  - `agent_memory.get_budgets(conn) -> tuple[int, int, int]` → `(user, memory, project)`, defaults `(1400, 2200, 2048)`.
  - `chat._memory_message(label, filename, content, used: int, budget: int) -> dict[str, str]`.

- [ ] **Step 1: Write the failing tests**

In `test_agent_memory.py`, replace the two `get_budgets` assertions with three-value ones:

```python
def test_get_budgets_defaults_per_file(conn):
    assert get_budgets(conn) == (1400, 2200, 2048)


def test_get_budgets_reads_each_key_and_falls_back_for_user(conn):
    conn.execute("INSERT INTO app_settings (key, value, updated_at) VALUES ('memory_budget_agent','900', datetime('now'))")
    conn.execute("INSERT INTO app_settings (key, value, updated_at) VALUES ('memory_budget_memory','3000', datetime('now'))")
    conn.commit()
    assert get_budgets(conn) == (900, 3000, 2048)
```

Add a truncation-by-character test:

```python
def test_read_memory_truncates_by_characters(tmp_path):
    key = "writer"
    seed_memory_file("agent", tmp_path, key, "USER.md")
    write_memory("agent", tmp_path, key, "USER.md", "é" * 100)
    text = read_memory("agent", tmp_path, key, "USER.md", 40)
    body = text.split("\n…[truncated at")[0]
    assert len(body) == 40            # 40 characters, 80 bytes
    assert "40 chars" in text
```

In `test_briefing.py`, the memory-injection tests assert usage headers:

```python
def test_memory_block_reports_usage_in_characters(...):
    write_memory("agent", tmp_path, "writer", "USER.md", "### USER.md\n\nUser is 32.")
    messages = _provider_messages(conn, thread_id, _agent_of(conn, agent_id), "hi", data_dir=tmp_path)
    block = next(m for m in messages if "User is 32." in m["content"])
    assert "## Agent memory — USER.md" in block["content"]
    assert "/1400 chars" in block["content"]
```

- [ ] **Step 2: Run them, watch them fail**

Run: `cd backend && uv run pytest tests/test_agent_memory.py tests/test_briefing.py -q`
Expected: FAIL — `get_budgets` returns 2 values; `40 chars` absent; `/1400 chars` absent.

- [ ] **Step 3: Implement**

- `TRUNCATION_MARKER` text → `chars`; `read_memory` slices `text[:budget]` by characters (no byte walk).
- Budget keys: add `USER_BUDGET_KEY = "memory_budget_user"`, `MEMORY_BUDGET_KEY = "memory_budget_memory"`; `get_budgets` returns three values, reading `memory_budget_agent` only as the user fallback when `memory_budget_user` is absent.
- `chat._memory_messages`: read USER.md with the user budget, MEMORY.md with the memory budget (no shared remainder), PROJECT.md with the project budget; pass `used=len(content)` and `budget` into `_memory_message`, which renders `## Agent memory — USER.md` then `_{used}/{budget} chars_` then the content.
- `_has_facts` needs no change (`#`-prefixed header and the marker are already skipped).

- [ ] **Step 4: Run to green**

Run: `cd backend && uv run pytest tests/test_agent_memory.py tests/test_briefing.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/agent_memory.py backend/app/services/chat.py backend/tests/test_agent_memory.py backend/tests/test_briefing.py
git commit -m "count memory budgets in characters, one per file"
```

---

### Task 2: Memory store operations (pure)

**Files:**
- Create: `backend/app/services/memory_tool.py`
- Test: `backend/tests/test_memory_tool.py`

**Interfaces:**
- Produces:
  - `memory_tool.split_file(text: str) -> tuple[str, list[str]]` — header block (leading `#`/blank lines) and entries.
  - `memory_tool.join_file(header: str, entries: list[str]) -> str`
  - `memory_tool.apply_operations(text: str, budget: int, target: str, operations: list[dict]) -> dict` — result keys `success`, `target`, `applied`, `usage`, `entries` (the resulting entry list), and on failure `error`, `current_entries`.
  - `usage` and the budget are both the **rendered file's** length in characters: `len(join_file(header, entries))`.

- [ ] **Step 1: Write the failing tests**

```python
def test_add_then_usage_reports_the_rendered_file_length():
    # "# USER.md\n\n" (12) + "User is 32." (11) + "\n§\n" (3) + "User likes popcorn." (19)
    text = "# USER.md\n\nUser is 32."
    out = apply_operations(text, 1400, "user", [{"action": "add", "content": "User likes popcorn."}])
    assert out["success"] is True
    assert out["usage"] == "45/1400"
    assert out["entries"] == ["User is 32.", "User likes popcorn."]

def test_exact_duplicate_is_a_no_op():
    out = apply_operations("# H\n\nUser is 32.", 1400, "user", [{"action": "add", "content": "User is 32."}])
    assert out["success"] is True
    assert out["duplicate"] is True
    assert out["usage"] == "16/1400"

def test_patch_replaces_only_the_span():
    text = "# H\n\nUser is 32.§User likes popcorn."
    out = apply_operations(text, 1400, "user", [{"action": "patch", "old_text": "32", "content": "33"}])
    assert out["success"] is True
    assert out["entries"] == ["User is 33.", "User likes popcorn."]

def test_ambiguous_old_text_errors():
    text = "# H\n\nUser likes tea.§User likes tea a lot."
    out = apply_operations(text, 1400, "user", [{"action": "remove", "old_text": "likes tea"}])
    assert out["success"] is False
    assert "more specific" in out["error"]

def test_overflow_errors_with_current_entries_and_shortfall():
    text = "# H\n\n" + "x" * 30
    out = apply_operations(text, 40, "user", [{"action": "add", "content": "y" * 10}])
    assert out["success"] is False
    assert "free" in out["error"]
    assert out["current_entries"] == ["x" * 30]

def test_batch_is_all_or_nothing():
    text = "# H\n\nUser is 32."
    ops = [{"action": "add", "content": "A"}, {"action": "remove", "old_text": "nope"}]
    out = apply_operations(text, 1400, "user", ops)
    assert out["success"] is False and out["applied"] == []

def test_control_characters_are_refused():
    out = apply_operations("# H", 1400, "user", [{"action": "add", "content": "bad\x00fact"}])
    assert out["success"] is False
```

- [ ] **Step 2: Run, watch fail** — `cd backend && uv run pytest tests/test_memory_tool.py -q` → ImportError.

- [ ] **Step 3: Implement**

Entry format: header is the leading run of blank/`#` lines; entries are the rest split on lines that are exactly `§`. Rules: `add` needs `content`; `patch` needs `old_text` + `content`; `remove` needs `old_text`; matching is case-folded substring over entries; `patch` requires the span once inside the matched entry and replaces only that span; control chars other than `\n`/`\t` and entries over 500 chars are refused; all operations resolve against a working copy and the character budget is checked once on the final rendered file; `usage` is `f"{used}/{budget}"`.

- [ ] **Step 4: Run to green** — same command, PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/memory_tool.py backend/tests/test_memory_tool.py
git commit -m "apply memory operations to a store text"
```

---

### Task 3: The tool itself

**Files:**
- Modify: `backend/app/services/memory_tool.py`
- Modify: `backend/app/memory_templates/USER.md`, `MEMORY.md`, `PROJECT.md`
- Test: `backend/tests/test_memory_tool.py`, `backend/tests/test_agent_memory.py`

**Interfaces:**
- Consumes: `apply_operations`, `split_file`, `join_file` (Task 2); `agent_memory.get_budgets`, `write_memory`, `seed_memory_file`; `threads.get_thread`.
- Produces:
  - `memory_tool.MEMORY_TOOL: dict` — the JSON schema from the spec, name `memory`.
  - `memory_tool.execute(conn, thread_id: int, data_dir: Path, arguments: str) -> str` — always returns a JSON string, never raises.

- [ ] **Step 1: Write the failing tests**

```python
def test_execute_writes_the_agent_user_file(conn, thread_id, tmp_path):
    result = json.loads(execute(conn, thread_id, tmp_path, '{"target":"user","operations":[{"action":"add","content":"User is 32."}]}'))
    assert result["success"] is True
    assert "User is 32." in (tmp_path / "memory/agents/writer/USER.md").read_text()

def test_execute_targets_memory_file(conn, thread_id, tmp_path):
    execute(conn, thread_id, tmp_path, '{"target":"memory","operations":[{"action":"add","content":"Repo uses uv."}]}')
    assert "Repo uses uv." in (tmp_path / "memory/agents/writer/MEMORY.md").read_text()

def test_bad_arguments_return_an_error_string(conn, thread_id, tmp_path):
    assert json.loads(execute(conn, thread_id, tmp_path, "not json"))["success"] is False

def test_empty_memory_key_refuses(conn, tmp_path):
    agent = conn.execute("INSERT INTO agents (name, system_prompt, model, created_at, updated_at) VALUES ('Bare','','m', '2026-01-01', '2026-01-01')").lastrowid
    tid = create_thread(conn, agent).id
    out = json.loads(execute(conn, tid, tmp_path, '{"target":"user","operations":[]}'))
    assert out["success"] is False
```

- [ ] **Step 2: Run, watch fail** — `uv run pytest tests/test_memory_tool.py -q` → `execute` missing.

- [ ] **Step 3: Implement** — resolve thread → agent (`memory_key`, `system`); refuse `system=1` and empty key with a clear error; seed the file if absent; read it; `apply_operations` with the target's budget; on success `write_memory`; return the result as `json.dumps`. Catch `Exception` and return `{"success": false, "error": str(exc)}`.

- [ ] **Step 4: Run to green.**

- [ ] **Step 5: Fix the template prose and pin the budget precedence (carried from Task 1's review)**

The shipped templates still tell the model `Budget: 2048 bytes (app setting memory_budget_agent), shared with …`, which now contradicts the `_24/1400 chars_` header injected beside it. Update the budget comment line in `memory_templates/USER.md` (1400 chars, `memory_budget_user`), `MEMORY.md` (2200 chars, `memory_budget_memory`) and `PROJECT.md` (2048 chars, `memory_budget_project`), keeping the `§` sentence and the template-only shape (no facts), so `_has_facts` still yields no block for a fresh file.

Also add the missing precedence test in `test_agent_memory.py`, because a swap of the two reads would currently pass the suite:

```python
def test_stored_user_budget_wins_over_the_agent_fallback(conn):
    conn.execute("INSERT INTO app_settings (key, value, updated_at) VALUES ('memory_budget_agent','900', datetime('now'))")
    conn.execute("INSERT INTO app_settings (key, value, updated_at) VALUES ('memory_budget_user','1500', datetime('now'))")
    conn.commit()
    assert get_budgets(conn)[0] == 1500
```

Run: `cd backend && uv run pytest tests/test_agent_memory.py tests/test_briefing.py -q`
Expected: PASS, including the template-only-no-block tests.

- [ ] **Step 6: Commit**

```bash
git add backend/app/services/memory_tool.py backend/app/memory_templates/USER.md backend/app/memory_templates/MEMORY.md backend/app/memory_templates/PROJECT.md backend/tests/test_memory_tool.py backend/tests/test_agent_memory.py
git commit -m "execute the memory tool and fix the template budget prose"
```

---

### Task 4: Provider events and tool calls

**Files:**
- Create: `backend/app/providers/events.py`
- Modify: `backend/app/providers/openrouter.py`
- Modify: `backend/app/services/chat.py` — the single consumer: unwrap `TextDelta.text`, ignore tool-call events (Task 5 replaces this loop with the round loop)
- Test: `backend/tests/test_openrouter.py` (create if absent; otherwise extend)
- Test: `backend/tests/test_chat.py`, `backend/tests/test_briefing.py` — their `stream_chat` fakes must yield `TextDelta` rather than a bare string

**Interfaces:**
- Produces:
  - `events.TextDelta(text: str)`, `events.ToolCallDelta(index: int, id: str | None, name: str | None, arguments: str)`, `events.ToolCall(id: str, name: str, arguments: str)`.
  - `events.ToolCallAccumulator` with `feed(event: ToolCallDelta) -> None` and `calls() -> list[ToolCall]`.
  - `openrouter.stream_chat(messages, model, *, tools: list[dict] | None = None, client=None, api_key=None, base_url=None)` yielding `TextDelta | ToolCallDelta`.
  - `openrouter.ToolsUnsupportedError(ProviderError)`.

- [ ] **Step 1: Write the failing tests**

```python
def test_text_and_fragmented_tool_calls_are_parsed():
    lines = [
        'data: {"choices":[{"delta":{"content":"I will save that."}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"memory","arguments":""}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"target\\":\\"user\\","}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"operations\\":[]}"}}]}}]}',
        "data: [DONE]",
    ]
    out = [event for line in lines for event in _events_from_sse_line(line)]
    acc = ToolCallAccumulator()
    for event in out:
        if isinstance(event, ToolCallDelta):
            acc.feed(event)
    assert out[0] == TextDelta("I will save that.")
    assert acc.calls() == [ToolCall(id="call_1", name="memory", arguments='{"target":"user","operations":[]}')]

def test_400_mentioning_tools_raises_tools_unsupported(monkeypatch):
    ...  # fake response 400 with body "tools are not supported"
```

- [ ] **Step 2: Run, watch fail.**

- [ ] **Step 3: Implement** — `_events_from_sse_line(line) -> list[event]`; `stream_chat` adds `tools` to the payload only when passed; on HTTP 400 whose body contains `tool`, raise `ToolsUnsupportedError`; other 4xx/5xx keep raising `ProviderError`.

- [ ] **Step 3b: Adapt the one caller.** `chat.stream_run` iterates `stream_chat(...)` and currently treats every item as text. After this task it iterates events and appends only `TextDelta.text`, ignoring tool-call events until Task 5, so runtime behaviour is unchanged and the existing chat tests stay green. Their `stream_chat` fakes must yield `TextDelta`. Do not add the round loop, the guidance block or tool execution here — that is Task 5.

- [ ] **Step 4: Run to green** — `uv run pytest tests/test_openrouter.py tests/test_chat.py tests/test_briefing.py -q`, then the full backend suite once.

- [ ] **Step 5: Commit**

```bash
git add backend/app/providers/events.py backend/app/providers/openrouter.py backend/app/services/chat.py backend/tests/test_openrouter.py backend/tests/test_chat.py backend/tests/test_briefing.py
git commit -m "stream typed events from the provider and unwrap them in the chat loop"
```

---

### Task 5: The run loop

**Files:**
- Modify: `backend/app/services/chat.py`
- Test: `backend/tests/test_chat.py`, `backend/tests/test_briefing.py`

**Interfaces:**
- Consumes: Task 3 `execute`, `MEMORY_TOOL`; Task 4 events.
- Produces: `chat.MAX_TOOL_ROUNDS = 3`; `chat.MEMORY_GUIDANCE: str`; `chat.stream_run` unchanged signature.
- `stream_run` resolves `settings.app_data_dir` **once** per run and passes that same path to `_provider_messages(data_dir=…)` and to `execute(data_dir=…)`; tests monkeypatch `app.services.chat.settings.app_data_dir` to `tmp_path`, which is how the loop and the tool agree on where memory lives.

- [ ] **Step 1: Write the failing tests**

```python
def test_a_tool_round_writes_memory_then_answers(monkeypatch, conn, thread_id, tmp_path):
    payloads = []
    _patch_events(monkeypatch, payloads, rounds=[
        [ToolCallDelta(0, "call_1", "memory", '{"target":"user","operations":[{"action":"add","content":"User is 32."}]}')],
        [TextDelta("Noted — you're 32.")],
    ])
    _collect(stream_run(conn, thread_id, "my age is 32, store it"))
    assert "User is 32." in (tmp_path / "memory/agents/writer/USER.md").read_text()
    assert payloads[1][-2]["role"] == "assistant" and payloads[1][-2]["tool_calls"][0]["id"] == "call_1"
    assert payloads[1][-1] == {"role": "tool", "tool_call_id": "call_1", "content": ANY}

def test_round_three_then_a_tool_less_final_request(...):
    # three tool rounds, then a fourth payload with no "tools" key
def test_system_agent_gets_no_tool_and_no_guidance(...):
    # payload has neither "tools" nor MEMORY_GUIDANCE
def test_cancelled_run_keeps_the_written_fact(...):
```

Also update `_patch_capture` in `test_briefing.py` and any `stream_chat` mock to yield `TextDelta`, and the `_patch_events` helper yields `ToolCallDelta`s.

- [ ] **Step 2: Run, watch fail.**

- [ ] **Step 3: Implement**

- `_provider_messages(..., include_tools: bool = False)`: when `include_tools` and the agent is not `system` and `memory_key` is set, append `{"role": "system", "content": MEMORY_GUIDANCE}` after the briefing block.
- `stream_run`: build payload with `include_tools`; loop over rounds; accumulate text and tool calls; on calls, execute each, append assistant `tool_calls` message plus one `tool` message per call; after the third execution make one final request with `include_tools=False`; `ToolsUnsupportedError` → rebuild payload without tools and without guidance, then retry once; everything else unchanged (statuses, `mark_pending`, `RUN_ERROR`, cancellation).
- A `ToolCall` whose `name` is empty (an argument fragment arrived with no first fragment for that index) is **not executed**: its `tool` message carries a readable error telling the model the call was malformed, and the round still counts. Never call `execute` with an empty name, and never let a nameless call vanish silently.
- A round's tool results are `execute`'s JSON string as-is, including `success: false` and its `error`; the loop never rewrites or summarises them. A duplicate-only success writes nothing (Task 3's rule), so the loop must not assume a `success: true` changed the file.

- [ ] **Step 4: Run to green** — `uv run pytest tests/test_chat.py tests/test_briefing.py -q`.

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/chat.py backend/tests/test_chat.py backend/tests/test_briefing.py
git commit -m "run memory tool rounds inside a chat turn"
```

---

### Task 6: Give new agents a memory key

**Files:**
- Modify: `backend/app/db.py`, `backend/app/services/agents.py`
- Test: `backend/tests/test_agents.py`, `backend/tests/test_db.py`

**Interfaces:**
- Produces: `db.next_memory_key(conn, table: str, source_column: str, source: str) -> str` — the same slug + `-2` rule as the backfill; `backfill_memory_keys` uses it; `agents.create_agent` sets the key at insert.

- [ ] **Step 1: Write the failing test**

```python
def test_agent_created_while_running_gets_a_memory_key(conn):
    agent = create_agent(conn, AgentCreate(name="42 peer", system_prompt="", model="m", temperature=0.7))
    assert agent.memory_key == "42-peer"
```

- [ ] **Step 2: Run, watch fail** — key is `''`.

- [ ] **Step 3: Implement** — extract the unique-slug loop from `backfill_memory_keys` into `next_memory_key`, call it from `create_agent` before the insert (same transaction).

- [ ] **Step 4: Run to green** — `uv run pytest tests/test_agents.py tests/test_db.py -q`.

- [ ] **Step 5: Commit**

```bash
git add backend/app/db.py backend/app/services/agents.py backend/tests/test_agents.py backend/tests/test_db.py
git commit -m "give an agent its memory key when it is created"
```

---

### Task 7: Whole-suite verification and live proof

**Files:**
- Modify: `.superpowers/sdd/2026-12-28-agent-memory/progress.md` (gitignored ledger)

- [ ] **Step 1: Run everything**

Run: `cd backend && uv run pytest -q && uv run ruff check app tests`
Expected: all green; ruff shows only the 3 pre-existing errors in `provider_key.py` / `test_opencode.py`.
Run: `cd frontend && npx vitest run && npx tsc --noEmit -p .`
Expected: 628 passed / 73 files, tsc clean (frontend untouched, proves no accidental coupling).

- [ ] **Step 2: Prove it live, read-only**

Call `memory_tool.execute` in a Python process against a copy of the live DB and a `/tmp/opencode/...` data dir: add "User is 32 years old", then `add` it again (duplicate no-op), then overflow a 100-char budget and print the error. Nothing under `data/` may change: record `data/app.sqlite3` and `backend/app.sqlite3` counts before and after.

- [ ] **Step 3: Record** R48 in the ledger: contract, budgets, loop cap, the write-survives-cancellation decision, test counts, live evidence.

- [ ] **Step 4: Hand back** — the user tests in the browser: say "my age is 32, store it", then start a new chat and ask the age.

## Self-Review

- Spec coverage: budgets/units (Task 1), tool schema and operations (Tasks 2–3), provider events and tools (Task 4), loop cap / fallback / cancellation (Task 5), empty-key registration and creation-time backfill (Tasks 3, 6), guidance block (Task 5), usage header (Task 1), tests and live proof (Task 7). Phase-2 items (approval staging, Settings editor, PROJECT.md target) are excluded by the spec and appear in no task.
- Type consistency: `apply_operations(text, budget, target, operations) -> dict` is used only through `execute`; `TextDelta`/`ToolCallDelta`/`ToolCall`/`ToolCallAccumulator` are defined once in `providers/events.py` and referenced by name in Task 5; `get_budgets` returns three values from Task 1 onward and `_memory_messages` is its only consumer.
- Review Focus: empty/unparsable arguments → Task 3 (`test_bad_arguments_return_an_error_string`); parallel calls → Task 4 accumulator + Task 5 payload assertion; empty `memory_key` → Task 3 refusal + Task 5 no-tool test + Task 6 creation fix; non-tool 400 → Task 4 keeps raising `ProviderError`; accents vs character budget → Task 1 character-count test.
- Proportion: seven tasks, no code bodies beyond the algorithm-level rules in Task 2.
