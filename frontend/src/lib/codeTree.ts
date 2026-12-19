export interface TreeNode {
  name: string
  path: string
  type: 'dir' | 'file'
  children: TreeNode[]
}

export function isPreviewable(path: string): boolean {
  const name = path.split('/').pop() ?? path
  return name !== '.env' && !name.startsWith('.env.')
}

export function filterFiles(files: string[], query: string): string[] {
  const needle = query.trim().toLowerCase()
  return files.filter(
    (path) => isPreviewable(path) && path.toLowerCase().includes(needle),
  )
}

export function buildTree(files: string[]): TreeNode[] {
  const root: TreeNode[] = []
  for (const path of files.filter(isPreviewable)) {
    const parts = path.split('/').filter(Boolean)
    let level = root
    let prefix = ''
    for (let i = 0; i < parts.length; i += 1) {
      const name = parts[i]
      prefix = prefix ? `${prefix}/${name}` : name
      const isFile = i === parts.length - 1
      let node = level.find((item) => item.name === name)
      if (!node) {
        node = { name, path: prefix, type: isFile ? 'file' : 'dir', children: [] }
        level.push(node)
      }
      if (!isFile) level = node.children
    }
  }
  const sort = (nodes: TreeNode[]): void => {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    })
    for (const node of nodes) sort(node.children)
  }
  sort(root)
  return root
}
