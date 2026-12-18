/** Command palette: actions, sessions and projects behind one search field. */
import { useId, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { useDialogFocus } from '../hooks/useDialogFocus'
import type { Project, Thread } from '../types'

export type PaletteActionId = 'new-chat' | 'new-session' | 'add-project' | 'settings'

export interface PaletteAction {
  id: PaletteActionId
  label: string
}

export interface CommandPaletteProps {
  threads: Thread[]
  projects: Project[]
  actions: PaletteAction[]
  onSelectThread: (threadId: number) => void
  onSelectProject: (projectId: number) => void
  onAction: (id: PaletteActionId) => void
  onClose: () => void
}

type Item =
  | { kind: 'action'; id: PaletteActionId; label: string; detail: null }
  | { kind: 'thread'; id: number; label: string; detail: string | null }
  | { kind: 'project'; id: number; label: string; detail: string }

/** Newest 50 sessions are enough to browse; a query still searches all of them. */
const MAX_SESSIONS = 50

export function CommandPalette({
  threads,
  projects,
  actions,
  onSelectThread,
  onSelectProject,
  onAction,
  onClose,
}: CommandPaletteProps): ReactElement {
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, true, onClose)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const baseId = useId()

  const q = query.trim().toLowerCase()
  const hit = (label: string, detail: string | null) =>
    q === '' ||
    label.toLowerCase().includes(q) ||
    (detail ?? '').toLowerCase().includes(q)

  // Filter before the cap: a session older than the newest 50 must stay findable.
  const sessionItems: Item[] = [...threads]
    .sort((a, b) =>
      a.created_at === b.created_at
        ? b.id - a.id
        : a.created_at < b.created_at
          ? 1
          : -1,
    )
    .filter((thread) => hit(thread.title, thread.project_name ?? null))
    .slice(0, MAX_SESSIONS)
    .map((thread) => ({
      kind: 'thread',
      id: thread.id,
      label: thread.title,
      detail: thread.project_name ?? null,
    }))

  const projectItems: Item[] = projects
    .filter((project) => hit(project.name, project.path))
    .map((project) => ({
      kind: 'project',
      id: project.id,
      label: project.name,
      detail: project.path,
    }))

  const actionItems: Item[] = actions
    .filter((action) => hit(action.label, null))
    .map((action) => ({
      kind: 'action',
      id: action.id,
      label: action.label,
      detail: null,
    }))

  const items = [...actionItems, ...sessionItems, ...projectItems]

  function run(item: Item) {
    if (item.kind === 'action') onAction(item.id)
    else if (item.kind === 'thread') onSelectThread(item.id)
    else onSelectProject(item.id)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (items.length === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((index) => (index + 1) % items.length)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((index) => (index - 1 + items.length) % items.length)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const item = items[activeIndex] ?? items[0]
      if (item) run(item)
    }
  }

  const groups = [
    { key: 'actions', label: 'Actions', items: actionItems },
    { key: 'sessions', label: 'Sessions', items: sessionItems },
    { key: 'projects', label: 'Projects', items: projectItems },
  ].filter((group) => group.items.length > 0)

  let flatIndex = -1

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center p-[var(--space-4)] pt-[10vh]"
      style={{ backgroundColor: 'var(--overlay)' }}
      role="presentation"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="w-full max-w-[560px] overflow-hidden rounded-[var(--radius-lg)] border"
        style={{
          backgroundColor: 'var(--surface)',
          borderColor: 'var(--edge)',
          boxShadow: '0 6px 16px var(--shadow)',
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <input
          aria-label="Search commands"
          className="w-full border-b bg-transparent px-[var(--space-3)] py-[var(--space-2)] text-sm outline-none"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
          placeholder="Search sessions, projects and actions"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActiveIndex(0)
          }}
          onKeyDown={onKeyDown}
        />
        <div className="max-h-[60vh] overflow-y-auto py-[var(--space-2)]">
          {items.length === 0 ? (
            <p
              className="px-[var(--space-3)] py-[var(--space-2)] text-sm"
              style={{ color: 'var(--ink-muted)' }}
            >
              No matches.
            </p>
          ) : (
            groups.map((group) => (
              <section key={group.key} className="mb-[var(--space-2)] last:mb-0">
                <h2
                  id={`${baseId}-${group.key}`}
                  className="section-label mb-[var(--space-1)] px-[var(--space-3)]"
                >
                  {group.label}
                </h2>
                <ul role="listbox" aria-labelledby={`${baseId}-${group.key}`}>
                  {group.items.map((item) => {
                    flatIndex += 1
                    const current = flatIndex === activeIndex
                    return (
                      <li
                        key={`${item.kind}-${item.id}`}
                        role="option"
                        aria-selected={current}
                        className="flex cursor-pointer items-center justify-between gap-[var(--space-2)] px-[var(--space-3)] py-[var(--space-2)] text-sm"
                        style={{
                          backgroundColor: current ? 'var(--bg)' : 'transparent',
                          color: current ? 'var(--ink)' : 'var(--ink-muted)',
                        }}
                        onClick={() => run(item)}
                      >
                        <span className="truncate">{item.label}</span>
                        {item.detail && (
                          <span
                            className="truncate text-xs"
                            style={{ color: 'var(--ink-faint)' }}
                          >
                            {item.detail}
                          </span>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
