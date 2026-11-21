/** Left rail: projects, add project, settings, and help. */
import type { Project } from '../types'

export type RailSection = 'home' | 'settings' | 'help'

export interface AppRailProps {
  projects: Project[]
  selectedProjectId: number | null
  section: RailSection
  onHome: () => void
  onSelectProject: (projectId: number | null) => void
  onAddProject: () => void
  onSettings: () => void
  onHelp: () => void
  onDeleteProject: (project: Project) => void | Promise<void>
}

const itemClass =
  'flex h-8 w-full min-w-0 items-center gap-[var(--space-2)] rounded-[var(--radius-sm)] px-[var(--space-2)] text-left text-sm'

export function AppRail({
  projects,
  selectedProjectId,
  section,
  onHome,
  onSelectProject,
  onAddProject,
  onSettings,
  onHelp,
  onDeleteProject,
}: AppRailProps) {
  return (
    <aside
      aria-label="Projects"
      className="flex h-full w-[240px] shrink-0 flex-col border-r p-[var(--space-2)]"
      style={{ backgroundColor: 'var(--sidebar)', borderColor: 'var(--edge)' }}
    >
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
            return (
              <li key={project.id} className="group flex items-center gap-[var(--space-1)]">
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
                    style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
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
                  className="hidden rounded-[var(--radius-sm)] px-[var(--space-1)] text-xs group-hover:block"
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
      </div>
    </aside>
  )
}
