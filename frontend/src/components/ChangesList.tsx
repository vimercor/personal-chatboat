/** Working-tree changes of the workspace; a row opens the file's diff. */
import type { GitChangedFile, GitLetter } from '../api/opencode'

interface ChangesListProps {
  files: GitChangedFile[]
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
  if (files.length === 0) return <Note>Working tree clean</Note>
  return (
    <ul className="flex flex-col p-[var(--space-1)] text-sm">
      {files.map((file) => {
        const isActive = file.path === activePath
        return (
          <li key={file.path}>
            <button
              type="button"
              aria-current={isActive ? 'true' : undefined}
              title={file.path}
              className="flex w-full min-w-0 items-center gap-[var(--space-2)] rounded-[var(--radius-sm)] px-[var(--space-1)] py-[1px] text-left"
              style={{
                backgroundColor: isActive ? 'var(--surface)' : 'transparent',
                color: isActive ? 'var(--ink)' : 'var(--ink-muted)',
              }}
              onClick={() => onOpen(file.path)}
            >
              <span
                className="flex-none font-mono text-xs"
                style={{ color: statusColor(file.status) }}
              >
                {file.status}
              </span>
              <span className="truncate">{file.path}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
