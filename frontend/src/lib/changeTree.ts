/** Groups changed file paths into a sorted, nested folder tree. */

export interface ChangeTreeFile<T extends { path: string }> {
  kind: 'file'
  name: string
  path: string
  entry: T
}

export interface ChangeTreeFolder<T extends { path: string }> {
  kind: 'folder'
  name: string
  path: string
  children: ChangeTreeNode<T>[]
}

export type ChangeTreeNode<T extends { path: string }> =
  | ChangeTreeFolder<T>
  | ChangeTreeFile<T>

function sortNodes<T extends { path: string }>(
  nodes: ChangeTreeNode<T>[],
): void {
  nodes.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  })
  for (const node of nodes) {
    if (node.kind === 'folder') sortNodes(node.children)
  }
}

/**
 * Build a folder tree from entries that carry a `/`-separated path.
 * Folders sort before files, siblings sort alphabetically, and file leaves
 * keep their original entry payload.
 */
export function buildChangeTree<T extends { path: string }>(
  entries: readonly T[],
): ChangeTreeNode<T>[] {
  const root: ChangeTreeNode<T>[] = []
  for (const entry of entries) {
    const parts = entry.path.split('/').filter(Boolean)
    if (parts.length === 0) continue
    let level = root
    let prefix = ''
    for (let index = 0; index < parts.length; index += 1) {
      const name = parts[index]
      prefix = prefix === '' ? name : `${prefix}/${name}`
      const isFile = index === parts.length - 1
      if (isFile) {
        level.push({ kind: 'file', name, path: prefix, entry })
        continue
      }
      let folder = level.find(
        (node): node is ChangeTreeFolder<T> =>
          node.kind === 'folder' && node.name === name,
      )
      if (folder === undefined) {
        folder = { kind: 'folder', name, path: prefix, children: [] }
        level.push(folder)
      }
      level = folder.children
    }
  }
  sortNodes(root)
  return root
}
