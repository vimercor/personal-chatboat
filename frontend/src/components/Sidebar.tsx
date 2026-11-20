import { useState } from 'react'
import type { Agent, Thread } from '../types'

export interface SidebarProps {
  threads: Thread[]
  activeThreadId: number | null
  agents: Agent[]
  onSelectThread: (threadId: number) => void
  /**
   * Starts a new thread. With no argument, the app picks its default agent;
   * with an agent, it starts a NEW thread attached to that chosen agent.
   */
  onNewThread: (agent?: Agent) => void
  /** Starts a new OpenCode-backed thread (remote session). */
  onNewOpenCodeThread?: () => void
  onNewAgent: () => void
  onEditAgent: (agent: Agent) => void
  /** Documented superset: renames a thread; parent refreshes the list. */
  onRenameThread?: (threadId: number, title: string) => void | Promise<void>
  /** Documented superset: deletes a thread; parent refreshes the list. */
  onDeleteThread?: (threadId: number) => void | Promise<void>
  /**
   * Documented superset: deletes an agent from the sidebar. A 409 (agent in
   * use) is surfaced inline next to the agent row.
   */
  onDeleteAgent?: (agent: Agent) => void | Promise<void>
}

/** Buckets a thread's creation date into the sidebar's date groups. */
function dateGroup(createdAt: string): string {
  const now = new Date()
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  )
  const created = new Date(createdAt)
  const days = Math.floor(
    (startOfToday.getTime() - new Date(
      created.getFullYear(),
      created.getMonth(),
      created.getDate(),
    ).getTime()) / 86_400_000,
  )
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days <= 7) return 'Previous 7 days'
  return 'Older'
}

const GROUP_ORDER = ['Today', 'Yesterday', 'Previous 7 days', 'Older']

/** One rename-in-place thread row, with a hover trash button. */
function ThreadItem({
  thread,
  active,
  onSelectThread,
  onRenameThread,
  onDeleteThread,
}: {
  thread: Thread
  active: boolean
  onSelectThread: (threadId: number) => void
  onRenameThread?: (threadId: number, title: string) => void | Promise<void>
  onDeleteThread?: (threadId: number) => void | Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(thread.title)

  if (editing) {
    return (
      <li>
        <input
          aria-label="Rename thread"
          className="w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]"
          style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
          value={draft}
          autoFocus
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && draft.trim()) {
              setEditing(false)
              void onRenameThread?.(thread.id, draft.trim())
            } else if (event.key === 'Escape') {
              setDraft(thread.title)
              setEditing(false)
            }
          }}
          onBlur={() => {
            if (draft.trim() && draft.trim() !== thread.title) {
              void onRenameThread?.(thread.id, draft.trim())
            }
            setEditing(false)
          }}
        />
      </li>
    )
  }

  return (
    <li className="group flex items-center">
      <button
        type="button"
        className="min-w-0 flex-1 truncate rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
        style={{
          backgroundColor: active ? 'var(--surface)' : 'transparent',
          color: active ? 'var(--accent)' : 'var(--ink)',
        }}
        onClick={() => onSelectThread(thread.id)}
      >
        {thread.title}
      </button>
      {onRenameThread && (
        <button
          type="button"
          aria-label={`Rename thread ${thread.title}`}
          className="ml-1 hidden rounded-[var(--radius-sm)] px-[var(--space-1)] text-xs group-hover:block"
          style={{ color: 'var(--ink-muted)' }}
          onClick={() => {
            setDraft(thread.title)
            setEditing(true)
          }}
        >
          ✏️
        </button>
      )}
      {onDeleteThread && (
        <button
          type="button"
          aria-label={`Delete thread ${thread.title}`}
          className="ml-1 hidden rounded-[var(--radius-sm)] px-[var(--space-1)] text-xs group-hover:block"
          style={{ color: 'var(--ink-muted)' }}
          onClick={() => {
            if (window.confirm(`Delete "${thread.title}"? This removes its messages too.`)) {
              void onDeleteThread(thread.id)
            }
          }}
        >
          🗑
        </button>
      )}
    </li>
  )
}

/**
 * App sidebar: date-grouped thread list plus an Agents section that doubles
 * as the agent picker (click an agent to start a new thread with it) and
 * offers per-agent edit and a "+ New agent" action.
 */
export function Sidebar({
  threads,
  activeThreadId,
  agents,
  onSelectThread,
  onNewThread,
  onNewOpenCodeThread,
  onNewAgent,
  onEditAgent,
  onRenameThread,
  onDeleteThread,
  onDeleteAgent,
}: SidebarProps) {
  const groups = GROUP_ORDER.map((label) => ({
    label,
    threads: threads.filter((t) => dateGroup(t.created_at) === label),
  })).filter((group) => group.threads.length > 0)
  const [agentError, setAgentError] = useState<string | null>(null)

  return (
    <aside
      className="flex h-full w-[260px] shrink-0 flex-col overflow-y-auto border-r p-[var(--space-3)]"
      style={{ backgroundColor: 'var(--sidebar)', borderColor: 'var(--edge)' }}
      aria-label="Sidebar"
    >
      <button
        type="button"
        className="mb-[var(--space-2)] rounded-[var(--radius-md)] px-[var(--space-2)] py-[var(--space-2)] text-sm font-medium"
        style={{ backgroundColor: 'var(--accent)', color: 'var(--surface)' }}
        onClick={() => onNewThread()}
      >
        + New thread
      </button>
      {onNewOpenCodeThread && (
        <button
          type="button"
          className="mb-[var(--space-3)] rounded-[var(--radius-md)] border px-[var(--space-2)] py-[var(--space-2)] text-sm"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
          onClick={onNewOpenCodeThread}
        >
          + OpenCode thread
        </button>
      )}

      {groups.map((group) => (
        <section key={group.label} className="mb-[var(--space-3)]">
          <h2
            className="mb-[var(--space-1)] text-xs font-medium uppercase tracking-wide"
            style={{ color: 'var(--ink-faint)' }}
          >
            {group.label}
          </h2>
          <ul>
            {group.threads.map((t) => (
              <ThreadItem
                key={t.id}
                thread={t}
                active={t.id === activeThreadId}
                onSelectThread={onSelectThread}
                onRenameThread={onRenameThread}
                onDeleteThread={onDeleteThread}
              />
            ))}
          </ul>
        </section>
      ))}

      <section className="mt-auto pt-[var(--space-3)]">
        <div className="mb-[var(--space-1)] flex items-center justify-between">
          <h2
            className="text-xs font-medium uppercase tracking-wide"
            style={{ color: 'var(--ink-faint)' }}
          >
            Agents
          </h2>
          <button
            type="button"
            className="rounded-[var(--radius-sm)] px-[var(--space-1)] py-[var(--space-1)] text-xs"
            style={{ color: 'var(--accent)' }}
            onClick={onNewAgent}
          >
            + New agent
          </button>
        </div>
        {agentError && (
          <p role="alert" className="mb-1 px-[var(--space-2)] text-xs" style={{ color: 'var(--accent)' }}>
            {agentError}
          </p>
        )}
        <ul>
          {agents.map((agent) => (
            <li key={agent.id} className="group flex items-center gap-[var(--space-1)]">
              <button
                type="button"
                className="min-w-0 flex-1 truncate rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
                style={{ color: 'var(--ink)' }}
                title="Start a new thread with this agent"
                onClick={() => onNewThread(agent)}
              >
                {agent.name}
              </button>
              <button
                type="button"
                className="hidden rounded-[var(--radius-sm)] px-[var(--space-1)] py-[var(--space-1)] text-xs group-hover:block"
                style={{ color: 'var(--ink-muted)' }}
                aria-label={`Edit agent ${agent.name}`}
                onClick={() => onEditAgent(agent)}
              >
                Edit
              </button>
              {onDeleteAgent && (
                <button
                  type="button"
                  className="hidden rounded-[var(--radius-sm)] px-[var(--space-1)] py-[var(--space-1)] text-xs group-hover:block"
                  style={{ color: 'var(--ink-muted)' }}
                  aria-label={`Delete agent ${agent.name}`}
                  onClick={() => {
                    if (window.confirm(`Delete agent "${agent.name}"?`)) {
                      setAgentError(null)
                      void Promise.resolve(onDeleteAgent(agent)).catch((err: unknown) =>
                        setAgentError(
                          err instanceof Error ? err.message : 'Delete failed',
                        ),
                      )
                    }
                  }}
                >
                  🗑
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </aside>
  )
}
