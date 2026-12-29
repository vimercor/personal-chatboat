# Proactive memory and a self-model

Date: 2026-12-29. Status: approved. Builds on
`2026-12-29-memory-tool-design.md`, which stays the authority for the tool,
stores and budgets. This document changes only what the model is told and how
one template line is maintained.

## Why

The memory tool works, but only when the user asks for it: in thread 200 the
user had to say *"my age is 32, store it"*. They do not want to say that. They
want the assistant to remember on its own — both what stays true and what is
going on at the moment — and to keep a model of itself, the way a therapist
keeps notes on the relationship rather than only a fact sheet about the patient.

## Approaches

1. **Self-model as entries in `MEMORY.md`.** Chosen. Hermes keeps the agent's
   own notes in `MEMORY.md` (environment, conventions, lessons, what worked)
   and keeps identity in a human-written file. No schema change, no new store,
   and the file is already injected and budgeted.
2. **A separate agent-owned `SELF.md`.** Rejected for now. Clearer seam and its
   own budget, but a third writable target, template, injection block, tests,
   and it drifts toward a second persona. Revisit if `MEMORY.md` proves too
   crowded.
3. **Keep saving explicit-only.** Rejected by the user: the phrase is the
   friction.

## Decisions

- Saving is proactive. The model saves without being asked when it learns
  something durable or current about the user, and writes its own working notes
  to `memory`.
- `USER.md` holds the user model: identity, the people in their life, health,
  goals, preferences, communication style.
- `MEMORY.md` holds the agent's self-model and current circumstances: what
  works with this person, what to avoid, and dated lines such as
  `2026-12-29: …`.
- Circumstances are dated, replaced when they change, and removed when they
  stop being true, because the session briefing may summarise them away.
- Corrections patch or remove the existing entry instead of adding a second
  one.
- The agent may use what it remembers: refer back, notice a pattern across
  conversations, ask how something turned out. It must not diagnose or present
  itself as a substitute for professional care, and it names that boundary once
  rather than in every reply.
- Identity stays human-owned in the agent's system prompt; the agent does not
  write its own persona.

## Non-goals

- No background post-turn review call. It costs one provider request per turn;
  it is the fallback if the in-turn rule proves too weak.
- No new store, no schema change, no frontend change.
- No approval gate (still phase 2), no `PROJECT.md` writes (still phase 2).
- No change to budgets, truncation, overflow or duplicate semantics.

## Changes

1. `MEMORY_GUIDANCE` in `backend/app/services/chat.py` is replaced with the
   approved block below.
2. `backend/app/memory_templates/MEMORY.md` retitles to
   `# MEMORY.md — your notes on working with this person`.
3. The header refresh on write (added in `d89e694`, which rewrites the
   `# Budget:` line) also rewrites the `# <file> — …` title line from the
   template, so existing files stop claiming "what is true now" the first time
   the agent saves. Other header lines are left verbatim.
4. Tests pin the new contract.

### The approved guidance block

> You keep a memory. Save without being asked whenever the user tells you
> something that will still matter later: who they are (name, age, where they
> live, work), the people in their life, health, goals, preferences, and how
> they like to be spoken to — those go to `user`. Save your own working notes
> to `memory`: what you have learned about helping this person, what works and
> what to avoid, and their current circumstances dated like `2026-12-29: …`.
> Write about the user in the third person and about your own approach in the
> first. When they correct something, patch or remove the old entry instead of
> adding another. Replace a circumstance when it changes and remove it once it
> stops being true. Do not save one-off questions, trivia, or anything already
> in the files above. If a store is full, remove or shorten entries in the same
> turn and retry.
>
> You may use what you remember: refer back to something they told you, notice
> a pattern across conversations, ask how something you knew about turned out.
> You are not their therapist and must not diagnose or present yourself as a
> substitute for professional care; if what they bring needs more than
> conversation, say so plainly and point them to a professional, once — not in
> every reply.

## Risks

- `memory_budget_memory` is 2200 characters. Proactive saving presses on it
  sooner, and the model consolidates in-turn when it overflows, so it chooses
  what to forget. Raising the budget is a settings row, not a code change.
- A small model may still hesitate. The fallback is a post-turn review call,
  deliberately out of scope here.
- Existing files keep their old description line under the title; only the
  title and budget lines are refreshed.
- The not-a-therapist sentence is prompt text, not a guarantee. It reduces role
  drift; it does not remove it.

## Verification

- Tests: the guidance block carries the no-asking rule, names both stores and
  the dated-circumstance rule, and carries the not-a-therapist line; the
  MEMORY.md template title is the new one; a write refreshes both the title and
  budget lines on an old-style file and leaves any other header line alone.
- Live check on agent "42 peer": say *"I turned 33"* with no request, open a new
  chat, ask the age. It must answer 33, and `USER.md` must show one corrected
  age rather than two. Mention a current circumstance and confirm a dated line
  in `MEMORY.md`.
