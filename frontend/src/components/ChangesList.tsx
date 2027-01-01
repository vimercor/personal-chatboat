/** Working-tree changes of the workspace; a row opens the file's diff. */
import { useState } from 'react'
import type { GitChangedFile, GitLetter } from '../api/opencode'
import {
  buildChangeTree,
  type ChangeTreeNode,
} from '../lib/changeTree'
import {
  mergeChangeLists,
  type MergedChange,
  type ToolFileChange,
} from '../lib/toolTimeline'

interface ChangesListProps {
  files: GitChangedFile[]
  toolFiles?: ToolFileChange[]
  repo?: string | null
  branch?: string | null
  activePath: string | null
  error: string | null
  loading: boolean
  onOpen: (path: string) => void
}

/** Last path segment of a repository/worktree path. */
function pathBase(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  return trimmed.split(/[\\/]/).pop() || path
}

/** Parent directory of a repository/worktree path, when there is one. */
function pathParent(path: string): string | null {
  const trimmed = path.replace(/[\\/]+$/, '')
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return index > 0 ? trimmed.slice(0, index) : null
}

/** Compact repository/worktree + branch header shown in every panel state. */
function ChangesHeader({
  repo,
  branch,
}: {
  repo?: string | null
  branch?: string | null
}) {
  const repoName = repo ? pathBase(repo) : null
  const parent = repo ? pathParent(repo) : null
  const branchName = branch?.trim() ? branch.trim() : null
  if (repoName === null && branchName === null) return null
  return (
    <div
      data-testid="changes-repo-header"
      className="flex flex-none items-center gap-[var(--space-1)] overflow-hidden border-b px-[var(--space-2)] py-[var(--space-1)] text-[0.7rem]"
      style={{ borderColor: 'var(--edge)' }}
    >
      {repoName !== null && (
        <span
          className="min-w-0 flex-none truncate font-medium"
          title={repo ?? undefined}
          style={{ color: 'var(--ink-muted)' }}
        >
          {repoName}
        </span>
      )}
      {repoName !== null && parent !== null && (
        <span
          className="min-w-0 truncate font-mono text-[0.65rem]"
          title={repo ?? undefined}
          style={{ color: 'var(--ink-faint)' }}
        >
          {parent}
        </span>
      )}
      {branchName !== null && (
        <span
          className="ml-auto min-w-0 flex-none truncate rounded-[var(--radius-sm)] px-[var(--space-1)] font-mono text-[0.65rem]"
          title="Current branch"
          style={{
            backgroundColor: 'var(--surface)',
            color: 'var(--ink-muted)',
          }}
        >
          ⎇ {branchName}
        </span>
      )}
    </div>
  )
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

function countFiles(node: ChangeTreeNode<MergedChange>): number {
  if (node.kind === 'file') return 1
  return node.children.reduce((total, child) => total + countFiles(child), 0)
}

export function ChangesList({
  files,
  toolFiles = [],
  repo,
  branch,
  activePath,
  error,
  loading,
  onOpen,
}: ChangesListProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const header = <ChangesHeader repo={repo} branch={branch} />

  if (error !== null) {
    return (
      <>
        {header}
        <p
          role="alert"
          className="px-[var(--space-2)] py-[var(--space-1)] text-[0.7rem]"
          style={{ color: 'var(--danger)' }}
        >
          {error}
        </p>
      </>
    )
  }
  if (loading) {
    return (
      <>
        {header}
        <Note>Loading…</Note>
      </>
    )
  }
  if (files.length === 0 && toolFiles.length === 0) {
    return (
      <>
        {header}
        <Note>Working tree clean</Note>
      </>
    )
  }

  const entries = mergeChangeLists(files, toolFiles)
  const tree = buildChangeTree(entries)

  const toggleCollapsed = (path: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const renderFile = (node: ChangeTreeNode<MergedChange>) => {
    if (node.kind !== 'file') return null
    const entry = node.entry
    const isActive = entry.path === activePath
    const hasChurn =
      entry.additions !== undefined || entry.deletions !== undefined
    return (
      <li key={`file:${entry.path}`} data-origin={entry.origin}>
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
          <span className="truncate">{node.name}</span>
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
          {hasChurn && (
            <span className="ml-auto flex flex-none items-center gap-[var(--space-1)] font-mono text-[0.7rem]">
              {entry.additions !== undefined && (
                <span style={{ color: 'var(--diff-add)' }}>
                  +{entry.additions}
                </span>
              )}
              {entry.deletions !== undefined && (
                <span style={{ color: 'var(--diff-del)' }}>
                  −{entry.deletions}
                </span>
              )}
            </span>
          )}
        </button>
      </li>
    )
  }

  const renderNode = (node: ChangeTreeNode<MergedChange>) => {
    if (node.kind === 'file') return renderFile(node)
    const isCollapsed = collapsed.has(node.path)
    const count = countFiles(node)
    return (
      <li key={`folder:${node.path}`}>
        <button
          type="button"
          aria-expanded={!isCollapsed}
          title={node.path}
          className="flex w-full min-w-0 items-center gap-[var(--space-1)] rounded-[var(--radius-sm)] px-[var(--space-1)] py-[1px] text-left"
          style={{ color: 'var(--ink-muted)' }}
          onClick={() => toggleCollapsed(node.path)}
        >
          <span
            aria-hidden="true"
            className="flex-none font-mono text-[0.7rem]"
            style={{ color: 'var(--ink-faint)' }}
          >
            {isCollapsed ? '▸' : '▾'}
          </span>
          <span className="truncate">{node.name}</span>
          <span
            className="ml-auto flex-none font-mono text-[0.7rem]"
            style={{ color: 'var(--ink-faint)' }}
            title={`${count} files`}
          >
            {count}
          </span>
        </button>
        {!isCollapsed && (
          <ul className="flex flex-col pl-[var(--space-3)]">
            {node.children.map(renderNode)}
          </ul>
        )}
      </li>
    )
  }

  return (
    <>
      {header}
      <ul className="flex flex-col p-[var(--space-1)] text-sm">
        {tree.map(renderNode)}
      </ul>
    </>
  )
}
