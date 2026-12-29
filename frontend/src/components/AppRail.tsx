/** Left rail: projects, their folders, add project, settings, and help. */
import { useState, type ReactNode } from 'react'
import type { Folder, Project, ThreadSource } from '../types'

export type RailSection = 'home' | 'settings' | 'help'

export interface AppRailProps {
  projects: Project[]
  selectedProjectId: number | null
  section: RailSection
  folders: Folder[]
  /** Unfiled session count per project id. */
  unfiledCounts: Record<number, number>
  selectedFolderId: number | null
  folderFilter: number | 'unfiled' | null
  /** Active source filter; null means every source is shown. */
  sourceFilter: ThreadSource | null
  /** Sets the source filter; null clears it back to all sources. */
  onSelectSource: (source: ThreadSource | null) => void
  onHome: () => void
  /** Starts a local chat from the rail's intent zone. */
  onNewChat: () => void
  /** Opens the OpenCode session dialog from the rail's intent zone. */
  onNewSession: () => void
  onSelectProject: (projectId: number | null) => void
  onAddProject: () => void
  onSettings: () => void
  onHelp: () => void
  onDeleteProject: (project: Project) => void | Promise<void>
  /** Hides the rail on desktop; omitted when the rail cannot collapse. */
  onCollapse?: () => void
  onSelectFolder: (projectId: number, folderId: number) => void
  onSelectUnfiled: (projectId: number) => void
  onCreateFolder: (projectId: number, name: string) => void | Promise<void>
  onRenameFolder: (folderId: number, name: string) => void | Promise<void>
  onDeleteFolder: (folder: Folder) => void | Promise<void>
  /** Pane reorder menu; omitted on Home, Settings, and Help. */
  paneMenu?: ReactNode
}

const itemClass =
  'flex h-8 w-full min-w-0 items-center gap-[var(--space-2)] rounded-[var(--radius-sm)] px-[var(--space-2)] text-left text-sm'

const SOURCE_SEGMENTS: { value: ThreadSource; label: string }[] = [
  { value: 'chat', label: 'Human' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'imported', label: 'Imported' },
]

export function AppRail({
  projects,
  selectedProjectId,
  section,
  folders,
  unfiledCounts,
  selectedFolderId,
  folderFilter,
  sourceFilter,
  onSelectSource,
  onHome,
  onNewChat,
  onNewSession,
  onSelectProject,
  onAddProject,
  onSettings,
  onHelp,
  onDeleteProject,
  onCollapse,
  onSelectFolder,
  onSelectUnfiled,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  paneMenu,
}: AppRailProps) {
  const [expandedProjectId, setExpandedProjectId] = useState<number | null>(null)
  const [newFolderFor, setNewFolderFor] = useState<number | null>(null)
  const [newFolderName, setNewFolderName] = useState('')
  const [renamingFolderId, setRenamingFolderId] = useState<number | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [menuFolderId, setMenuFolderId] = useState<number | null>(null)
  const [folderError, setFolderError] = useState<string | null>(null)

  function message(error: unknown): string {
    return error instanceof Error ? error.message : 'Could not save the folder.'
  }

  async function submitNewFolder(projectId: number) {
    const name = newFolderName.trim()
    if (!name) return
    try {
      await onCreateFolder(projectId, name)
      setNewFolderName('')
      setNewFolderFor(null)
      setFolderError(null)
    } catch (error) {
      setFolderError(message(error))
    }
  }

  async function submitRename(folder: Folder) {
    const name = renameDraft.trim()
    if (!name || name === folder.name) {
      setRenameDraft('')
      setRenamingFolderId(null)
      return
    }
    try {
      await onRenameFolder(folder.id, name)
      setRenameDraft('')
      setRenamingFolderId(null)
      setFolderError(null)
    } catch (error) {
      setFolderError(message(error))
    }
  }

  return (
    <aside
      aria-label="Projects"
      className="flex h-full w-[240px] shrink-0 flex-col border-r p-[var(--space-2)]"
      style={{ backgroundColor: 'var(--sidebar)', borderColor: 'var(--edge)' }}
    >
      <div className="mb-[var(--space-1)] flex flex-col gap-[1px]">
        <button
          type="button"
          className={itemClass}
          style={{ color: 'var(--ink)' }}
          onClick={onNewChat}
        >
          <span aria-hidden="true" style={{ color: 'var(--ink-faint)' }}>
            +
          </span>
          <span className="truncate">New chat</span>
        </button>
        <button
          type="button"
          className={itemClass}
          style={{ color: 'var(--accent)' }}
          onClick={onNewSession}
        >
          <span aria-hidden="true">+</span>
          <span className="truncate">New session</span>
        </button>
      </div>

      <div className="mb-[var(--space-2)] flex items-center justify-between px-[var(--space-1)]">
        <button
          type="button"
          aria-label="Home"
          className={itemClass}
          style={{ color: section === 'home' ? 'var(--ink)' : 'var(--ink-muted)' }}
          onClick={onHome}
        >
          <span className="truncate font-medium">Home</span>
        </button>
        <div className="flex items-center gap-[var(--space-1)]">
          <button
            type="button"
            aria-label="Add project"
            title="Add project"
            className="rounded-[var(--radius-sm)] px-[var(--space-1)] py-[var(--space-1)] text-base leading-none"
            style={{ color: 'var(--ink-muted)' }}
            onClick={onAddProject}
          >
            +
          </button>
          {onCollapse && (
            <button
              type="button"
              aria-label="Hide sidebar"
              title="Hide sidebar"
              className="rounded-[var(--radius-sm)] px-[var(--space-1)] py-[var(--space-1)] text-sm leading-none"
              style={{ color: 'var(--ink-muted)' }}
              onClick={onCollapse}
            >
              «
            </button>
          )}
        </div>
      </div>

      <h2
        className="mb-[var(--space-1)] px-[var(--space-2)] text-xs font-medium uppercase tracking-wide"
        style={{ color: 'var(--ink-faint)' }}
      >
        Projects
      </h2>
      <button
        type="button"
        className={itemClass}
        style={{ color: 'var(--ink-muted)' }}
        onClick={onAddProject}
      >
        <span aria-hidden="true">+</span>
        <span className="truncate">Add project</span>
      </button>

      <div className="mt-[var(--space-1)] min-h-0 flex-1 overflow-y-auto">
        <ul>
          {projects.map((project) => {
            const selected = project.id === selectedProjectId
            const expanded = expandedProjectId === project.id
            const projectFolders = folders
              .filter((folder) => folder.project_id === project.id)
              .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
            const unfiled = unfiledCounts[project.id] ?? 0
            return (
              <li key={project.id}>
                <div className="flex items-center gap-[var(--space-1)]">
                  <button
                    type="button"
                    aria-label={`Toggle folders for ${project.name}`}
                    aria-expanded={expanded}
                    className="shrink-0 rounded-[var(--radius-sm)] px-[var(--space-1)] text-xs"
                    style={{ color: 'var(--ink-muted)' }}
                    onClick={() =>
                      setExpandedProjectId(expanded ? null : project.id)
                    }
                  >
                    {expanded ? '▾' : '▸'}
                  </button>
                  <button
                    type="button"
                    className={itemClass}
                    title={project.path}
                    style={{
                      backgroundColor: selected ? 'var(--surface)' : 'transparent',
                      color: selected ? 'var(--ink)' : 'var(--ink-muted)',
                    }}
                    onClick={() => onSelectProject(project.id)}
                  >
                    <span
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-xs uppercase"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent)',
                      }}
                      aria-hidden="true"
                    >
                      {(project.name.replace(/^[.]+/, '').charAt(0) ||
                        project.name.charAt(0)).toUpperCase()}
                    </span>
                    <span className="truncate">{project.name}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove project ${project.name}`}
                    className="shrink-0 rounded-[var(--radius-sm)] px-[var(--space-1)] text-xs"
                    style={{ color: 'var(--ink-muted)' }}
                    onClick={() => {
                      if (
                        window.confirm(
                          `Remove project "${project.name}"? Sessions stay, but lose their project label.`,
                        )
                      ) {
                        void onDeleteProject(project)
                      }
                    }}
                  >
                    ×
                  </button>
                </div>

                {expanded && (
                  <ul className="mb-[var(--space-1)] ml-[var(--space-4)] mt-[var(--space-1)] flex flex-col gap-[1px]">
                    {projectFolders.map((folder) => {
                      const active =
                        selectedFolderId === folder.id || folderFilter === folder.id
                      if (renamingFolderId === folder.id) {
                        return (
                          <li key={folder.id}>
                            <input
                              aria-label={`Rename folder ${folder.name}`}
                              className="w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]"
                              style={{
                                borderColor: 'var(--edge)',
                                backgroundColor: 'var(--bg)',
                                color: 'var(--ink)',
                              }}
                              value={renameDraft}
                              autoFocus
                              onChange={(event) => setRenameDraft(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') void submitRename(folder)
                                if (event.key === 'Escape') {
                                  setRenamingFolderId(null)
                                  setRenameDraft('')
                                  setFolderError(null)
                                }
                              }}
                              onBlur={() => void submitRename(folder)}
                            />
                          </li>
                        )
                      }
                      return (
                        <li
                          key={folder.id}
                          className="flex items-center gap-[var(--space-1)]"
                        >
                          <button
                            type="button"
                            aria-label={folder.name}
                            className="flex min-w-0 flex-1 items-center gap-[var(--space-2)] rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
                            style={{
                              backgroundColor: active
                                ? 'var(--surface)'
                                : 'transparent',
                              color: active
                                ? 'var(--accent)'
                                : 'var(--ink-muted)',
                            }}
                            onClick={() => onSelectFolder(project.id, folder.id)}
                          >
                            <span className="min-w-0 flex-1 truncate">
                              {folder.name}
                            </span>
                            {folder.session_count > 0 && (
                              <span
                                className="shrink-0 text-xs"
                                style={{ color: 'var(--ink-faint)' }}
                              >
                                {folder.session_count}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            aria-label={`Folder actions for ${folder.name}`}
                            aria-haspopup="menu"
                            aria-expanded={menuFolderId === folder.id}
                            className="shrink-0 rounded-[var(--radius-sm)] px-[var(--space-1)] leading-none"
                            style={{ color: 'var(--ink-muted)' }}
                            onClick={() =>
                              setMenuFolderId(
                                menuFolderId === folder.id ? null : folder.id,
                              )
                            }
                          >
                            ⋯
                          </button>
                          {menuFolderId === folder.id && (
                            <div
                              role="menu"
                              className="absolute z-20 min-w-[8.5rem] rounded-[var(--radius-md)] border p-[var(--space-1)]"
                              style={{
                                backgroundColor: 'var(--surface)',
                                borderColor: 'var(--edge)',
                                boxShadow: 'var(--shadow)',
                              }}
                            >
                              <button
                                type="button"
                                role="menuitem"
                                className="block w-full rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
                                style={{ color: 'var(--ink)' }}
                                onClick={() => {
                                  setMenuFolderId(null)
                                  setFolderError(null)
                                  setRenameDraft(folder.name)
                                  setRenamingFolderId(folder.id)
                                }}
                              >
                                Rename
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="block w-full rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
                                style={{ color: 'var(--danger)' }}
                                onClick={() => {
                                  setMenuFolderId(null)
                                  if (
                                    window.confirm(
                                      `Delete folder "${folder.name}"? Sessions in it become unfiled.`,
                                    )
                                  ) {
                                    void onDeleteFolder(folder)
                                  }
                                }}
                              >
                                Delete
                              </button>
                            </div>
                          )}
                        </li>
                      )
                    })}

                    {unfiled > 0 && (
                      <li>
                        <button
                          type="button"
                          className="flex w-full items-center rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
                          style={{
                            backgroundColor:
                              folderFilter === 'unfiled'
                                ? 'var(--surface)'
                                : 'transparent',
                            color:
                              folderFilter === 'unfiled'
                                ? 'var(--accent)'
                                : 'var(--ink-muted)',
                          }}
                          onClick={() => onSelectUnfiled(project.id)}
                        >
                          Unfiled · {unfiled}
                        </button>
                      </li>
                    )}

                    <li>
                      {newFolderFor === project.id ? (
                        <input
                          aria-label="Folder name"
                          className="w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]"
                          style={{
                            borderColor: 'var(--edge)',
                            backgroundColor: 'var(--bg)',
                            color: 'var(--ink)',
                          }}
                          placeholder="Folder name"
                          value={newFolderName}
                          autoFocus
                          onChange={(event) => setNewFolderName(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              void submitNewFolder(project.id)
                            }
                            if (event.key === 'Escape') {
                              setNewFolderFor(null)
                              setNewFolderName('')
                              setFolderError(null)
                            }
                          }}
                          onBlur={() => {
                            if (folderError === null) {
                              setNewFolderFor(null)
                              setNewFolderName('')
                            }
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          aria-label={`New folder in ${project.name}`}
                          className="w-full rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-xs"
                          style={{ color: 'var(--ink-faint)' }}
                          onClick={() => {
                            setFolderError(null)
                            setNewFolderFor(project.id)
                            setNewFolderName('')
                          }}
                        >
                          + New folder
                        </button>
                      )}
                    </li>
                    {folderError && (
                      <li>
                        <p
                          role="alert"
                          className="px-[var(--space-2)] py-[var(--space-1)] text-xs"
                          style={{ color: 'var(--danger)' }}
                        >
                          {folderError}
                        </p>
                      </li>
                    )}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
        {projects.length === 0 && (
          <p
            className="px-[var(--space-2)] py-[var(--space-1)] text-xs"
            style={{ color: 'var(--ink-faint)' }}
          >
            No projects yet.
          </p>
        )}
      </div>

      {/* No horizontal padding on the wrapper: the heading and each segment
          carry px-[var(--space-2)] themselves, so text lands at the same
          16px inset as every rail row (8px rail + 8px item) and the active
          pill's left edge lines up with the other item backgrounds. */}
      <div className="mt-[var(--space-2)] flex flex-col gap-[var(--space-1)]">
        <h2
          className="px-[var(--space-2)] text-xs font-medium uppercase tracking-wide"
          style={{ color: 'var(--ink-faint)' }}
        >
          Source
        </h2>
        <div
          role="group"
          aria-label="Filter by source"
          className="flex items-center gap-[1px]"
        >
          {SOURCE_SEGMENTS.map(({ value, label }) => {
            const active = sourceFilter === value
            return (
              <button
                key={value}
                type="button"
                aria-pressed={active}
                className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[1px] text-xs"
                style={{
                  backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                  color: active ? 'var(--ink)' : 'var(--ink-faint)',
                }}
                onClick={() => onSelectSource(active ? null : value)}
              >
                {label}
              </button>
            )
          })}
        </div>
      </div>

      <div
        className="mt-[var(--space-3)] flex flex-col gap-[var(--space-1)] border-t pt-[var(--space-2)]"
        style={{ borderColor: 'var(--edge)' }}
      >
        <button
          type="button"
          className={itemClass}
          style={{ color: section === 'settings' ? 'var(--ink)' : 'var(--ink-muted)' }}
          onClick={onSettings}
        >
          Settings
        </button>
        <button
          type="button"
          className={itemClass}
          style={{ color: section === 'help' ? 'var(--ink)' : 'var(--ink-muted)' }}
          onClick={onHelp}
        >
          Help
        </button>
        {paneMenu && <div className="flex justify-end">{paneMenu}</div>}
      </div>
    </aside>
  )
}
