/** Home: zero-state hero, recent threads, project cards, and sessions grouped by date or folder. */
import { useMemo, useRef, useState } from 'react'
import { formatRelativeTime, groupThreads } from '../lib/dates'
import { STARTERS } from '../lib/starters'
import type { Agent, Folder, Project, Thread } from '../types'
import { NewChatMenu } from './NewChatMenu'
import { SessionRow } from './SessionRow'
import { Breadcrumb } from './Breadcrumb'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  FolderIcon,
  PlusIcon,
  SearchIcon,
  TerminalIcon,
} from './icons'

export interface HomeViewProps {
  status?: 'loading' | 'ready' | 'error'
  onRetry?: () => void
  threads: Thread[]
  projects: Project[]
  selectedProjectId: number | null
  activeThreadId: number | null
  folders: Folder[]
  folderFilter: number | 'unfiled' | null
  onClearProject: () => void
  onSelectFolder: (folderId: number | null) => void
  onSelectUnfiled: () => void
  onCreateFolder: (projectId: number, name: string) => void | Promise<void>
  onMoveThread: (threadId: number, folderId: number | null) => void | Promise<void>
  onSelectThread: (threadId: number) => void
  onNewSession: () => void
  /** Chat agents offered when starting a chat; never the internal OpenCode one. */
  agents: Agent[]
  /** Starts a local chat, with the agent picked here when there is a choice. */
  onNewChat: (agent?: Agent) => void
  onRenameThread: (threadId: number, title: string) => void | Promise<void>
  onDeleteThread: (threadId: number) => void | Promise<void>
  /** Ids of the threads opened most recently, newest first. */
  recentThreadIds: number[]
  /** Opens a project from its card on Home. */
  onSelectProject: (projectId: number | null) => void
  /** Opens the add-project picker from the dashed card on Home. */
  onAddProject: () => void
  /** Starts a new chat from a zero-state starter, with its prompt prefilled. */
  onStartStarter: (prompt: string) => void
}

function newestFirst(threads: Thread[]): Thread[] {
  return [...threads].sort((a, b) => {
    if (a.created_at !== b.created_at) {
      return a.created_at < b.created_at ? 1 : -1
    }
    return b.id - a.id
  })
}

export function HomeView({
  status = 'ready',
  onRetry,
  threads,
  projects,
  selectedProjectId,
  activeThreadId,
  folders,
  folderFilter,
  onClearProject,
  onSelectFolder,
  onCreateFolder,
  onMoveThread,
  onSelectThread,
  onNewSession,
  agents,
  onNewChat,
  onRenameThread,
  onDeleteThread,
  recentThreadIds,
  onSelectProject,
  onAddProject,
  onStartStarter,
}: HomeViewProps) {
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  // The true zero-state: nothing to list, so nothing to search either. The
  // hero takes the page until a thread or a project exists.
  const zeroState = threads.length === 0 && projects.length === 0

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [folderName, setFolderName] = useState('')
  const [folderError, setFolderError] = useState<string | null>(null)
  const selectedProject =
    projects.find((project) => project.id === selectedProjectId) ?? null

  const projectFolders = useMemo(() => {
    if (!selectedProject) return []
    return folders
      .filter((folder) => folder.project_id === selectedProject.id)
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
  }, [folders, selectedProject])

  const scoped = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return threads.filter((thread) => {
      if (selectedProject && thread.project_id !== selectedProject.id) return false
      if (typeof folderFilter === 'number' && thread.folder_id !== folderFilter) {
        return false
      }
      if (folderFilter === 'unfiled' && thread.folder_id != null) return false
      if (!needle) return true
      return (
        thread.title.toLowerCase().includes(needle) ||
        (thread.project_name ?? '').toLowerCase().includes(needle)
      )
    })
  }, [query, folderFilter, selectedProject, threads])
  const searchEmpty = !zeroState && query.trim() !== '' && scoped.length === 0

  // Continue offers the last three opened threads that still exist. It hides
  // while a project, a search or a folder filter scopes the list: with none of
  // those, `scoped` is every thread, so existing is the only bar to clear.
  const continueThreads = useMemo(() => {
    if (selectedProject || query.trim() !== '' || folderFilter !== null) return []
    const byId = new Map(threads.map((thread) => [thread.id, thread]))
    return recentThreadIds
      .map((id) => byId.get(id))
      .filter((thread): thread is Thread => thread !== undefined)
      .slice(0, 3)
  }, [recentThreadIds, threads, selectedProject, query, folderFilter])

  // A thread shown as a Continue card leaves the list below; when Continue
  // hides, nothing is removed and the full list renders.
  const continuedIds = useMemo(
    () => new Set(continueThreads.map((thread) => thread.id)),
    [continueThreads],
  )
  const visibleScoped = useMemo(
    () => scoped.filter((thread) => !continuedIds.has(thread.id)),
    [scoped, continuedIds],
  )

  const groups = useMemo(
    () => (selectedProject ? [] : groupThreads(visibleScoped)),
    [visibleScoped, selectedProject],
  )

  // Session and folder counts for the project cards, derived from the same
  // threads and folders the lists below are built from.
  const projectStats = useMemo(() => {
    const sessions = new Map<number, number>()
    const folderCount = new Map<number, number>()
    for (const thread of threads) {
      if (thread.project_id != null) {
        sessions.set(thread.project_id, (sessions.get(thread.project_id) ?? 0) + 1)
      }
    }
    for (const folder of folders) {
      folderCount.set(folder.project_id, (folderCount.get(folder.project_id) ?? 0) + 1)
    }
    return { sessions, folderCount }
  }, [threads, folders])

  const activeFolder =
    typeof folderFilter === 'number'
      ? (folders.find((folder) => folder.id === folderFilter) ?? null)
      : null
  const folderLabel =
    activeFolder?.name ?? (folderFilter === 'unfiled' ? 'Unfiled' : null)
  const unfiledVisible = scoped.filter((thread) => thread.folder_id == null)

  function toggle(key: string) {
    setCollapsed((current) => ({ ...current, [key]: !current[key] }))
  }

  async function submitFolder(event: React.FormEvent) {
    event.preventDefault()
    const name = folderName.trim()
    if (!name || !selectedProject) return
    try {
      await onCreateFolder(selectedProject.id, name)
      setFolderName('')
      setCreatingFolder(false)
      setFolderError(null)
    } catch (error) {
      setFolderError(
        error instanceof Error ? error.message : 'Could not create the folder.',
      )
    }
  }

  if (status !== 'ready') {
    return (
      <main className="flex flex-1 justify-center gap-[var(--space-2)] py-[var(--space-6)] text-sm" style={{ color: 'var(--ink-muted)' }}>
        {status === 'loading' ? (
          <p role="status">Loading sessions…</p>
        ) : (
          <>
            <p role="alert">Could not load Home.</p>
            <button type="button" className="self-start underline" onClick={onRetry}>Retry</button>
          </>
        )}
      </main>
    )
  }

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto flex w-full max-w-[945px] flex-col gap-[var(--space-4)] px-[var(--space-6)] py-[var(--space-6)] max-md:px-[var(--space-3)]">
        <div className="flex flex-wrap items-center justify-between gap-[var(--space-2)]">
          <div className="min-w-0">
            {selectedProject ? (
              <Breadcrumb
                items={[
                  { label: 'Home', onClick: onClearProject },
                  folderLabel
                    ? {
                        label: selectedProject.name,
                        title: selectedProject.path,
                        onClick: () => onSelectFolder(null),
                      }
                    : {
                        label: selectedProject.name,
                        title: selectedProject.path,
                      },
                  ...(folderLabel ? [{ label: folderLabel }] : []),
                ]}
              />
            ) : (
              <h1
                className="truncate text-base font-medium"
                style={{ color: 'var(--ink)' }}
              >
                Sessions
              </h1>
            )}
          </div>
          <div className="flex gap-[var(--space-2)]">
            <NewChatMenu
              agents={agents}
              onNewChat={onNewChat}
              triggerClassName="shell-button"
            >
              <PlusIcon />
              <span className="sr-only">+</span>{' '}
              <span>New chat</span>
            </NewChatMenu>
            <button
              type="button"
              className="inline-flex items-center gap-[var(--space-1)] rounded-[var(--radius-md)] px-[var(--space-2)] py-[var(--space-1)] text-sm font-medium"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--on-accent)' }}
              onClick={onNewSession}
            >
              <TerminalIcon />
              <span className="sr-only">+</span>{' '}
              <span>New session</span>
            </button>
          </div>
        </div>

        {zeroState && (
          // `isolate` keeps the -z-10 backdrop above Home's own background; in
          // the page's stacking context it is painted underneath <main>.
          <section className="relative isolate flex flex-col items-center gap-[var(--space-3)] py-[var(--space-6)] text-center">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 -z-10"
              style={{ background: 'radial-gradient(60% 60% at 50% 0%, var(--accent-soft), transparent 70%)' }}
            />
            <h2 className="text-[length:var(--text-hero)] font-medium" style={{ color: 'var(--ink)' }}>
              Nothing here yet
            </h2>
            <p className="text-sm" style={{ color: 'var(--ink-muted)' }}>
              Start a chat, or add a project to give OpenCode a workspace.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-[var(--space-2)]">
              <NewChatMenu
                agents={agents}
                onNewChat={onNewChat}
                triggerClassName="rounded-[var(--radius-md)] px-[var(--space-3)] py-[var(--space-2)] text-sm font-medium"
                triggerStyle={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--on-accent)',
                }}
              >
                Start a chat
              </NewChatMenu>
              <button
                type="button"
                className="rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm"
                style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
                onClick={onAddProject}
              >
                Add a project
              </button>
            </div>
            <div className="flex w-full max-w-md flex-col border-t border-[var(--edge)]">
              {STARTERS.map((starter) => (
                <button
                  key={starter.id}
                  type="button"
                  className="list-row w-full px-[var(--space-3)] py-[var(--space-2)] text-left text-sm"
                  style={{ color: 'var(--ink-muted)' }}
                  onClick={() => onStartStarter(starter.prompt)}
                >
                  {starter.label}
                </button>
              ))}
            </div>
          </section>
        )}

        {!zeroState && (
          <div className="relative flex items-center" data-testid="thread-search">
            <span
              className="pointer-events-none absolute left-[var(--space-2)] flex items-center"
              style={{ color: 'var(--ink-faint)' }}
            >
              <SearchIcon />
            </span>
            <input
              ref={searchRef}
              aria-label="Search sessions"
              type="search"
              className="w-full rounded-[var(--radius-lg)] border py-[var(--space-2)] text-sm outline-none focus:border-[var(--accent)]"
              style={{
                borderColor: 'var(--edge)',
                backgroundColor: 'var(--surface)',
                color: 'var(--ink)',
                paddingLeft: 'calc(var(--space-4) + var(--space-2))',
                paddingRight: 'var(--space-8)',
              }}
              placeholder="Search sessions"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query !== '' && (
              <button
                type="button"
                aria-label="Clear search"
                title="Clear search"
                className="absolute right-[var(--space-2)] flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] hover:text-[var(--ink)]"
                style={{ color: 'var(--ink-faint)' }}
                onClick={() => {
                  setQuery('')
                  searchRef.current?.focus()
                }}
              >
                <CloseIcon className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}

        {continueThreads.length > 0 && (
          <section>
            <h2 className="section-label mb-[var(--space-2)]">Continue</h2>
            <div className="grid grid-cols-1 gap-[var(--space-2)] sm:grid-cols-3">
              {continueThreads.map((thread) => (
                <button
                  key={thread.id}
                  type="button"
                  className="card flex flex-col gap-[var(--space-1)] p-[var(--space-3)] text-left"
                  onClick={() => onSelectThread(thread.id)}
                >
                  <span
                    className="line-clamp-2 text-base font-medium"
                    style={{ color: 'var(--ink)' }}
                  >
                    {thread.title}
                  </span>
                  <span
                    className="flex flex-wrap items-center gap-[var(--space-1)] text-xs"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {thread.project_name && (
                      <span className="truncate">{thread.project_name}</span>
                    )}
                    {thread.engine === 'opencode' && (
                      <span
                        className="rounded-[var(--radius-sm)] px-[var(--space-1)]"
                        style={{
                          backgroundColor: 'var(--accent-soft)',
                          color: 'var(--ink)',
                        }}
                      >
                        OpenCode
                      </span>
                    )}
                    <span>{formatRelativeTime(thread.created_at)}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        {!selectedProject && query.trim() === '' && projects.length > 0 && (
          <section>
            <h2 className="section-label mb-[var(--space-2)]">Projects</h2>
            <div className="grid grid-cols-1 gap-[var(--space-2)] sm:grid-cols-2">
              {projects.map((project) => {
                const sessionCount = projectStats.sessions.get(project.id) ?? 0
                const folderCount = projectStats.folderCount.get(project.id) ?? 0
                const stats = [
                  `${sessionCount} session${sessionCount === 1 ? '' : 's'}`,
                  `${folderCount} folder${folderCount === 1 ? '' : 's'}`,
                  formatRelativeTime(project.last_opened_at),
                ]
                return (
                  <button
                    key={project.id}
                    aria-label={[project.name, project.path, ...stats].join(', ')}
                    type="button"
                    className="card flex items-start gap-[var(--space-2)] p-[var(--space-3)] text-left"
                    onClick={() => onSelectProject(project.id)}
                  >
                    <span className="card-tile" aria-hidden="true">
                      <FolderIcon />
                    </span>
                    <span className="flex min-w-0 flex-col gap-[var(--space-1)]">
                      <span
                        className="truncate text-[length:var(--text-section)] font-medium"
                        style={{ color: 'var(--ink)' }}
                      >
                        {project.name}
                      </span>
                      <span
                        className="truncate text-xs"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {project.path}
                      </span>
                      <span
                        className="text-xs"
                        style={{ color: 'var(--ink-faint)' }}
                      >
                        {stats.join(' · ')}
                      </span>
                    </span>
                  </button>
                )
              })}
              <button
                type="button"
                className="flex items-center justify-center gap-[var(--space-1)] rounded-[var(--radius-card)] border border-dashed p-[var(--space-3)] text-sm"
                style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
                onClick={onAddProject}
              >
                <PlusIcon />
                <span>Add project</span>
              </button>
            </div>
          </section>
        )}

        {searchEmpty && (
          <div className="flex justify-center text-sm" style={{ color: 'var(--ink-muted)' }}>
            <p>No sessions match this search.</p>
          </div>
        )}

        {!searchEmpty && selectedProject && folderFilter === null && (
          <div className="flex flex-col gap-[var(--space-2)]">
            {projectFolders.map((folder) => {
              const key = `folder-${folder.id}`
              const rows = newestFirst(
                scoped.filter((thread) => thread.folder_id === folder.id),
              )
              const isCollapsed = collapsed[key] ?? false
              return (
                <section key={folder.id}>
                  <h2 className="section-label mb-[var(--space-1)]">
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      className="flex items-center gap-[var(--space-1)]"
                      style={{ color: 'inherit' }}
                      onClick={() => toggle(key)}
                    >
                      {isCollapsed ? (
                        <ChevronRightIcon />
                      ) : (
                        <ChevronDownIcon />
                      )}
                      {folder.name}
                      <span>({rows.length})</span>
                    </button>
                  </h2>
                  {!isCollapsed && (
                    <ul>
                      {rows.map((thread) => (
                        <SessionRow
                          key={thread.id}
                          thread={thread}
                          active={thread.id === activeThreadId}
                          folders={folders}
                          onSelect={onSelectThread}
                          onRename={onRenameThread}
                          onDelete={onDeleteThread}
                          onMove={onMoveThread}
                        />
                      ))}
                    </ul>
                  )}
                </section>
              )
            })}

            {unfiledVisible.length > 0 && (
              <section>
                <h2 className="section-label mb-[var(--space-1)]">
                  <button
                    type="button"
                    aria-expanded={!(collapsed.unfiled ?? false)}
                    className="flex items-center gap-[var(--space-1)]"
                    style={{ color: 'inherit' }}
                    onClick={() => toggle('unfiled')}
                  >
                    {collapsed.unfiled ? (
                      <ChevronRightIcon />
                    ) : (
                      <ChevronDownIcon />
                    )}
                    Unfiled
                    <span>({unfiledVisible.length})</span>
                  </button>
                </h2>
                {!(collapsed.unfiled ?? false) && (
                  <ul>
                    {newestFirst(unfiledVisible).map((thread) => (
                      <SessionRow
                        key={thread.id}
                        thread={thread}
                        active={thread.id === activeThreadId}
                        folders={folders}
                        onSelect={onSelectThread}
                        onRename={onRenameThread}
                        onDelete={onDeleteThread}
                        onMove={onMoveThread}
                      />
                    ))}
                  </ul>
                )}
              </section>
            )}

            {creatingFolder ? (
              <form onSubmit={submitFolder}>
                <input
                  aria-label="New folder name"
                  className="w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]"
                  style={{
                    borderColor: 'var(--edge)',
                    backgroundColor: 'var(--surface)',
                    color: 'var(--ink)',
                  }}
                  placeholder="Folder name"
                  value={folderName}
                  autoFocus
                  onChange={(event) => setFolderName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      setCreatingFolder(false)
                      setFolderName('')
                      setFolderError(null)
                    }
                  }}
                />
                {folderError && (
                  <p
                    role="alert"
                    className="mt-[var(--space-1)] text-xs"
                    style={{ color: 'var(--danger)' }}
                  >
                    {folderError}
                  </p>
                )}
              </form>
            ) : (
              <button
                type="button"
                className="inline-flex items-center gap-[var(--space-1)] self-start rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-xs"
                style={{ color: 'var(--ink-muted)' }}
                onClick={() => {
                  setFolderError(null)
                  setCreatingFolder(true)
                }}
              >
                <PlusIcon />
                <span className="sr-only">+</span>{' '}
                <span>New folder</span>
              </button>
            )}
          </div>
        )}

        {!searchEmpty && selectedProject && folderFilter !== null && (
          <section>
            <h2 className="section-label mb-[var(--space-1)]">
              {activeFolder ? activeFolder.name : 'Unfiled'}
            </h2>
            <ul>
              {newestFirst(scoped).map((thread) => (
                <SessionRow
                  key={thread.id}
                  thread={thread}
                  active={thread.id === activeThreadId}
                  folders={folders}
                  onSelect={onSelectThread}
                  onRename={onRenameThread}
                  onDelete={onDeleteThread}
                  onMove={onMoveThread}
                />
              ))}
            </ul>
          </section>
        )}

        {!selectedProject && (
          <>
            {!zeroState && !searchEmpty && threads.length === 0 && (
              <p
                className="py-[var(--space-6)] text-center text-sm"
                style={{ color: 'var(--ink-faint)' }}
              >
                No sessions yet. Start a new session or add a project.
              </p>
            )}
            {groups.map((group) => (
              <section key={group.label}>
                <h2 className="section-label mb-[var(--space-1)]">
                  {group.label}
                </h2>
                <ul>
                  {group.threads.map((thread) => (
                    <SessionRow
                      key={thread.id}
                      thread={thread}
                      active={thread.id === activeThreadId}
                      showProject
                      folders={folders}
                      onSelect={onSelectThread}
                      onRename={onRenameThread}
                      onDelete={onDeleteThread}
                      onMove={onMoveThread}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </>
        )}

        {!searchEmpty && selectedProject &&
          folderFilter === null &&
          scoped.length === 0 &&
          projectFolders.length === 0 && (
            <p
              className="py-[var(--space-6)] text-center text-sm"
              style={{ color: 'var(--ink-faint)' }}
            >
              No sessions yet. Start a new session or make a folder.
            </p>
          )}
      </div>
    </main>
  )
}
