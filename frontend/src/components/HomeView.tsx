/** Home: searchable, date-grouped session list with project labels. */
import { useMemo, useState } from 'react'
import { groupThreads } from '../lib/dates'
import type { Project, Thread } from '../types'
import { SessionRow } from './SessionRow'

export interface HomeViewProps {
  threads: Thread[]
  projects: Project[]
  selectedProjectId: number | null
  activeThreadId: number | null
  onClearProject: () => void
  onSelectThread: (threadId: number) => void
  onNewSession: () => void
  onNewChat: () => void
  onRenameThread: (threadId: number, title: string) => void | Promise<void>
  onDeleteThread: (threadId: number) => void | Promise<void>
}

export function HomeView({
  threads,
  projects,
  selectedProjectId,
  activeThreadId,
  onClearProject,
  onSelectThread,
  onNewSession,
  onNewChat,
  onRenameThread,
  onDeleteThread,
}: HomeViewProps) {
  const [query, setQuery] = useState('')
  const selectedProject =
    projects.find((project) => project.id === selectedProjectId) ?? null

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const filtered = threads.filter((thread) => {
      if (selectedProject && thread.project_id !== selectedProject.id) return false
      if (!needle) return true
      return (
        thread.title.toLowerCase().includes(needle) ||
        (thread.project_name ?? '').toLowerCase().includes(needle)
      )
    })
    return groupThreads(filtered)
  }, [query, selectedProject, threads])

  return (
    <main className="flex flex-1 flex-col overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-[var(--space-4)] px-[var(--space-4)] py-[var(--space-6)]">
        <div className="flex flex-wrap items-center justify-between gap-[var(--space-2)]">
          <h1 className="text-base font-medium" style={{ color: 'var(--ink)' }}>
            {selectedProject ? selectedProject.name : 'Sessions'}
          </h1>
          <div className="flex gap-[var(--space-2)]">
            <button
              type="button"
              className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm"
              style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
              onClick={onNewChat}
            >
              + New chat
            </button>
            <button
              type="button"
              className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-sm font-medium"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--surface)' }}
              onClick={onNewSession}
            >
              + New session
            </button>
          </div>
        </div>

        <input
          aria-label="Search sessions"
          type="search"
          className="w-full rounded-[var(--radius-md)] border px-[var(--space-2)] py-[var(--space-2)] text-sm outline-none focus:border-[var(--accent)]"
          style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
          placeholder="Search sessions"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />

        {selectedProject && (
          <div className="flex items-center gap-[var(--space-2)] text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span className="truncate">{selectedProject.path}</span>
            <button
              type="button"
              className="rounded-[var(--radius-sm)] border px-[var(--space-1)]"
              style={{ borderColor: 'var(--edge)' }}
              onClick={onClearProject}
            >
              Clear
            </button>
          </div>
        )}

        {groups.length === 0 && (
          <p className="py-[var(--space-6)] text-center text-sm" style={{ color: 'var(--ink-faint)' }}>
            {threads.length === 0
              ? 'No sessions yet. Start a new session or add a project.'
              : 'No sessions match this search.'}
          </p>
        )}

        {groups.map((group) => (
          <section key={group.label}>
            <h2
              className="mb-[var(--space-1)] text-xs font-medium uppercase tracking-wide"
              style={{ color: 'var(--ink-faint)' }}
            >
              {group.label}
            </h2>
            <ul>
              {group.threads.map((thread) => (
                <SessionRow
                  key={thread.id}
                  thread={thread}
                  active={thread.id === activeThreadId}
                  showProject
                  onSelect={onSelectThread}
                  onRename={onRenameThread}
                  onDelete={onDeleteThread}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </main>
  )
}
