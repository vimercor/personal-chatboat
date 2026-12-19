/** Read-only workspace tree: expandable directories and clickable files. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { buildTree, type TreeNode } from '../lib/codeTree'

interface FileTreeProps {
  files: string[]
  activePath: string | null
  onOpenFile: (path: string) => void
}

/** Top-level directories start expanded; deeper directories start collapsed. */
function firstLevelDirs(nodes: TreeNode[]): string[] {
  return nodes.filter((node) => node.type === 'dir').map((node) => node.path)
}

interface TreeListProps {
  nodes: TreeNode[]
  expanded: Set<string>
  activePath: string | null
  onOpenFile: (path: string) => void
  onExpand: (path: string) => void
  onToggle: (path: string) => void
}

function TreeList({
  nodes,
  expanded,
  activePath,
  onOpenFile,
  onExpand,
  onToggle,
}: TreeListProps) {
  return (
    <ul className="flex flex-col">
      {nodes.map((node) => {
        if (node.type === 'dir') {
          const isExpanded = expanded.has(node.path)
          return (
            <li key={node.path}>
              <div className="flex items-center gap-[var(--space-1)]">
                <button
                  type="button"
                  aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${node.name}`}
                  aria-expanded={isExpanded}
                  className="flex h-5 w-4 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[0.65rem] leading-none"
                  style={{ color: 'var(--ink-faint)' }}
                  onClick={() => onToggle(node.path)}
                >
                  {isExpanded ? '▾' : '▸'}
                </button>
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  title={node.path}
                  className="flex min-w-0 flex-1 items-center rounded-[var(--radius-sm)] px-[var(--space-1)] py-[1px] text-left"
                  style={{ color: 'var(--ink-muted)' }}
                  onClick={() => onExpand(node.path)}
                >
                  <span className="truncate">{node.name}</span>
                </button>
              </div>
              {isExpanded && node.children.length > 0 && (
                <div className="ml-[var(--space-3)]">
                  <TreeList
                    nodes={node.children}
                    expanded={expanded}
                    activePath={activePath}
                    onOpenFile={onOpenFile}
                    onExpand={onExpand}
                    onToggle={onToggle}
                  />
                </div>
              )}
            </li>
          )
        }
        const isActive = activePath === node.path
        return (
          <li key={node.path}>
            <button
              type="button"
              aria-current={isActive ? 'true' : undefined}
              title={node.path}
              className="flex w-full min-w-0 items-center rounded-[var(--radius-sm)] py-[1px] pr-[var(--space-1)] text-left"
              style={{
                paddingLeft: 'calc(1rem + var(--space-1))',
                backgroundColor: isActive ? 'var(--surface)' : 'transparent',
                color: isActive ? 'var(--ink)' : 'var(--ink-muted)',
              }}
              onClick={() => onOpenFile(node.path)}
            >
              <span className="truncate">{node.name}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

export function FileTree({ files, activePath, onOpenFile }: FileTreeProps) {
  const tree = useMemo(() => buildTree(files), [files])
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(firstLevelDirs(tree)),
  )
  const knownTopLevel = useRef<Set<string>>(new Set(firstLevelDirs(tree)))

  useEffect(() => {
    const dirs = firstLevelDirs(tree)
    const added = dirs.filter((path) => !knownTopLevel.current.has(path))
    if (added.length === 0) return
    for (const path of dirs) knownTopLevel.current.add(path)
    setExpanded((current) => {
      const next = new Set(current)
      for (const path of added) next.add(path)
      return next
    })
  }, [tree])

  function expand(path: string) {
    setExpanded((current) => {
      if (current.has(path)) return current
      const next = new Set(current)
      next.add(path)
      return next
    })
  }

  function toggle(path: string) {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  return (
    <div className="min-h-0 overflow-auto p-[var(--space-1)] text-sm">
      {tree.length === 0 ? (
        <p className="px-[var(--space-2)] py-[var(--space-1)] text-xs" style={{ color: 'var(--ink-faint)' }}>
          No files
        </p>
      ) : (
        <TreeList
          nodes={tree}
          expanded={expanded}
          activePath={activePath}
          onOpenFile={onOpenFile}
          onExpand={expand}
          onToggle={toggle}
        />
      )}
    </div>
  )
}
