# Proactive Memory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the assistant save memory without being asked, and let `MEMORY.md` carry its own working notes and a model of itself.

**Architecture:** Prompt-only for the behaviour (one guidance block), plus one template retitle that the existing write-path header refresh keeps current. No schema, store, budget or frontend change.

**Tech Stack:** Python 3.13, pytest, SQLite, FastAPI backend.

**Spec:** `docs/superpowers/specs/2026-12-29-proactive-memory-design.md`

## Global Constraints

- The guidance text is the spec's approved block, copied verbatim. Do not reword it.
- Budgets are unchanged: `memory_budget_user` 1400, `memory_budget_memory` 2200, `memory_budget_project` 2048 characters.
- No frontend change, no schema change, no new store, no approval gate, no background review call.
- Stage by explicit path only. Never `git add -A`, `git add .`, `git commit -a`, `git stash` or `git checkout`.
- Full backend suite green; `ruff check app tests` shows only the three pre-existing errors (`provider_key.py:209`, `test_opencode.py:3332,3348`).
- Never write under `data/` or `backend/data/`; never start, stop or restart the dev servers.

## Review Focus

- A hand-edited `MEMORY.md` header must not lose lines the template does not own: only a `# <filename> — …` title line and a `# Budget:` line are rewritten, everything else survives.
- An existing store still titled "what is true now" must be retitled on the first save, with its entries intact.
- The guidance block rides every request for a memory-enabled agent, so its size is bounded: it stays under 1200 characters.
- A correction must not leave two ages in the file: the block says patch or remove the old entry.
- A dated circumstance that stops being true must not linger: the block says to remove it.

---

### Task 1: The proactive guidance block

**Files:**
- Modify: `backend/app/services/chat.py` (`MEMORY_GUIDANCE`)
- Test: `backend/tests/test_briefing.py`

**Interfaces:**
- Consumes: the existing `chat.MEMORY_GUIDANCE` constant and its append site in `_provider_messages`.
- Produces: a longer `MEMORY_GUIDANCE` string. Its name, type and use are unchanged; every test that compares against the constant keeps working.

- [ ] **Step 1: Write the failing test**

In `backend/tests/test_briefing.py`, next to the existing guidance tests:

```python
def test_guidance_asks_for_proactive_saving():
    text = chat.MEMORY_GUIDANCE
    assert "Save without being asked" in text
    assert "`user`" in text and "`memory`" in text
    assert "2026-12-29:" in text
    assert "patch or remove" in text
    assert "remove it once it stops being true" in text
    assert "not their therapist" in text
    assert "professional" in text
    assert len(text) <= 1200
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd backend && uv run pytest tests/test_briefing.py::test_guidance_asks_for_proactive_saving -q`
Expected: FAIL on `"Save without being asked" in text`.

- [ ] **Step 3: Replace `MEMORY_GUIDANCE`**

Replace the constant's value in `backend/app/services/chat.py` with the two-paragraph block under "The approved guidance block" in the spec, verbatim. Keep the constant's name, the surrounding comment, and the append site in `_provider_messages` unchanged.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd backend && uv run pytest tests/test_briefing.py::test_guidance_asks_for_proactive_saving -q`
Expected: PASS.

- [ ] **Step 5: Run the suites that consume the constant**

Run: `cd backend && uv run pytest tests/test_briefing.py tests/test_chat.py -q`
Expected: all pass; the tests compare against the constant, so the longer text is invisible to them.

- [ ] **Step 6: Commit**

```bash
git add -- backend/app/services/chat.py backend/tests/test_briefing.py
git commit -m "ask the model to save memory without being asked" -- backend/app/services/chat.py backend/tests/test_briefing.py
```

---

### Task 2: Retitle MEMORY.md and keep the title current

**Files:**
- Modify: `backend/app/memory_templates/MEMORY.md`
- Modify: `backend/app/services/agent_memory.py`
- Modify: `backend/app/services/memory_tool.py`
- Test: `backend/tests/test_memory_tool.py`
- Test: `backend/tests/test_data_dir.py` (existing assertion at `:101`)
- Test: `backend/tests/test_agent_memory.py` (existing assertion at `:142`)

**Interfaces:**
- Consumes: `agent_memory.template_budget_line(filename: str) -> str` and `memory_tool._refresh_budget(header: str, filename: str) -> str`, both added in `d89e694`.
- Produces: `agent_memory.template_title_line(filename: str) -> str` returning the template line starting `# {filename} — `, raising `ValueError` when absent; `memory_tool._refresh_header(header: str, filename: str) -> str` replacing `_refresh_budget`, which rewrites a `# Budget:` line and a `# {filename} — ` line and leaves every other line verbatim.

- [ ] **Step 1: Write the failing tests**

In `backend/tests/test_memory_tool.py`, after the stale-budget test:

```python
def test_execute_refreshes_a_stale_title_line_from_the_template(conn, thread_id, tmp_path):
    path = tmp_path / "memory/agents/writer/MEMORY.md"
    path.parent.mkdir(parents=True)
    path.write_text(
        "# MEMORY.md — what is true now\n"
        "\n"
        "# my own note\n"
        "# Budget: 2200 chars (app setting memory_budget_memory).\n"
        "Old fact.\n",
        encoding="utf-8",
    )

    result = json.loads(
        execute(
            conn,
            thread_id,
            tmp_path,
            json.dumps(
                {"target": "memory", "operations": [{"action": "add", "content": "New fact."}]}
            ),
        )
    )

    assert result["success"] is True
    text = path.read_text(encoding="utf-8")
    assert text.startswith("# MEMORY.md — your notes on working with this person")
    assert "what is true now" not in text
    assert "# my own note" in text
    assert "Old fact." in text and "New fact." in text
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd backend && uv run pytest tests/test_memory_tool.py::test_execute_refreshes_a_stale_title_line_from_the_template -q`
Expected: FAIL, `text.startswith(...)` false because the old title survives.

- [ ] **Step 3: Retitle the template**

In `backend/app/memory_templates/MEMORY.md`, change the first line to:

```
# MEMORY.md — your notes on working with this person
```

Leave the other two comment lines exactly as they are.

- [ ] **Step 4: Add `template_title_line`**

In `backend/app/services/agent_memory.py`, beside `template_budget_line`, add `template_title_line(filename: str) -> str`: validate the filename with `_require_filename`, read `_TEMPLATES_DIR / filename`, return the first line starting `f"# {filename} — "`, and raise `ValueError(f"template {filename} has no title line")` when none matches.

- [ ] **Step 5: Replace `_refresh_budget` with `_refresh_header`**

In `backend/app/services/memory_tool.py`, rename the helper and extend it: if the header contains no line starting `# Budget:` and none starting `f"# {filename} — "`, return it unchanged without reading either template line; otherwise fetch both template lines and rebuild with `splitlines(keepends=True)`, replacing a `# Budget:` line with the template budget line and a `f"# {filename} — "` line with the template title line, preserving each line's trailing newline and copying every other line verbatim. Update the call site, the docstring and the helper's name in comments.

- [ ] **Step 6: Run the new test to verify it passes**

Run: `cd backend && uv run pytest tests/test_memory_tool.py::test_execute_refreshes_a_stale_title_line_from_the_template -q`
Expected: PASS.

- [ ] **Step 7: Update the two assertions that pin the old title**

- `backend/tests/test_data_dir.py:101`: `memory.startswith("# MEMORY.md — your notes on working with this person")`.
- `backend/tests/test_agent_memory.py:142`: the same new title in the "template bytes are never introduced" assertion.

- [ ] **Step 8: Run the affected suites and then everything**

Run: `cd backend && uv run pytest tests/test_memory_tool.py tests/test_agent_memory.py tests/test_data_dir.py -q`
Expected: PASS.
Then: `cd backend && uv run pytest -q`
Expected: all pass (594 before this plan, plus two new tests).

- [ ] **Step 9: Commit**

```bash
git add -- backend/app/memory_templates/MEMORY.md backend/app/services/agent_memory.py backend/app/services/memory_tool.py backend/tests/test_memory_tool.py backend/tests/test_data_dir.py backend/tests/test_agent_memory.py
git commit -m "retitle MEMORY.md as the agent's own notes" -- backend/app/memory_templates/MEMORY.md backend/app/services/agent_memory.py backend/app/services/memory_tool.py backend/tests/test_memory_tool.py backend/tests/test_data_dir.py backend/tests/test_agent_memory.py
```

---

## Final verification (after both tasks)

- `cd backend && uv run pytest -q` — green, count recorded.
- `cd backend && uv run ruff check app tests` — only the three pre-existing errors.
- Live check on agent "42 peer": say *"I turned 33"* with no request, then a new chat asking the age; `USER.md` must hold one age, not two. Mention a current circumstance and confirm a dated `MEMORY.md` entry.
