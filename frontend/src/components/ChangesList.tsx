/** Working-tree changes of the workspace; a row opens the file's diff. */
import type { GitChangedFile, GitLetter } from '../api/opencode'
import { mergeChangeLists, type ToolFileChange } from '../lib/toolTimeline'

interface ChangesListProps {
  files: GitChangedFile[]
  toolFiles?: ToolFileChange[]
  activePath: string | null
  error: string | null
  loading: boolean
  onOpen: (path: string) => void
}

/** The porcelain letter keeps its conventional colour. */
function statusColor(status: GitLetter): string {
  switch (status) {
    case 'M':
      return 'var(--ink-muted)'
    case 'A':
      return 'var(--diff-add)'
    case 'D':
      return 'var(--danger)'
    case 'U':
      return 'var(--ink-faint)'
    case 'C':
      return 'var(--danger)'
  }
}

function Note({ children }: { children: string }) {
  return (
    <p
      className="px-[var(--space-2)] py-[var(--space-1)] text-xs"
      style={{ color: 'var(--ink-faint)' }}
    >
      {children}
    </p>
  )
}

export function ChangesList({
  files,
  toolFiles = [],
  activePath,
  error,
  loading,
  onOpen,
}: ChangesListProps) {
  if (error !== null) {
    return (
      <p
        role="alert"
        className="px-[var(--space-2)] py-[var(--space-1)] text-[0.7rem]"
        style={{ color: 'var(--danger)' }}
      >
        {error}
      </p>
    )
  }
  if (loading) return <Note>Loading…</Note>
  if (files.length === 0 && toolFiles.length === 0) {
    return <Note>Working tree clean</Note>
  }
  const entries = mergeChangeLists(files, toolFiles)
  return (
    <ul className="flex flex-col p-[var(--space-1)] text-sm">
      {entries.map((entry) => {
        const isActive = entry.path === activePath
        return (
          <li key={entry.path} data-origin={entry.origin}>
            <button
              type="button"
              aria-current={isActive ? 'true' : undefined}
              title={entry.path}
              className="flex w-full min-w-0 items-center gap-[var(--space-2)] rounded-[var(--radius-sm)] px-[var(--space-1)] py-[1px] text-left"
              style={{
                backgroundColor: isActive ? 'var(--surface)' : 'transparent',
                color: isActive ? 'var(--ink)' : 'var(--ink-muted)',
              }}
              onClick={() => onOpen(entry.path)}
            >
              <span
                className="flex-none font-mono text-xs"
                style={{
                  color:
                    entry.origin === 'tool'
                      ? 'var(--accent)'
                      : statusColor(entry.status),
                }}
              >
                {entry.status}
              </span>
              <span className="truncate">{entry.path}</span>
              {entry.origin !== 'git' && (
                <span
                  className="flex-none rounded-[var(--radius-sm)] px-[var(--space-1)] text-[0.65rem]"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    color: 'var(--accent)',
                  }}
                  title={`Touched by ${entry.tool ?? 'tool'} in this run`}
                >
                  run
                </span>
              )}
            </button>
          </li>
        )
      })}
    </ul>
  )
}
