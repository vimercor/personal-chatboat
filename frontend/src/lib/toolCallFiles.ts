import type { ToolCall } from '../types'

/** Tools whose input names the file they act on. */
const FILE_TOOLS = new Set(['read', 'edit', 'write', 'patch'])

/** Collapse repeated slashes and drop trailing ones; keep the root. */
function normalizeAbsolute(path: string): string {
  return path.replace(/\/+/g, '/').replace(/\/+$/, '') || '/'
}

/**
 * Accept only a clean workspace-relative file path: no absolute roots, no
 * traversal, no directory trailing slash, and no empty result.
 */
function cleanRelative(value: string): string | null {
  if (value === '' || value.startsWith('/') || value.startsWith('\\')) return null
  if (value.endsWith('/')) return null
  const segments = value.split('/')
  if (segments.some((segment) => segment === '..')) return null
  const relative = segments
    .filter((segment) => segment !== '' && segment !== '.')
    .join('/')
  return relative || null
}

/** Map an absolute path inside the workspace to its relative form. */
function relativeToWorkspace(path: string, workspace: string): string | null {
  const root = normalizeAbsolute(workspace)
  const target = normalizeAbsolute(path)
  if (root === '/') return cleanRelative(target.slice(1))
  if (!target.startsWith(root + '/')) return null
  return cleanRelative(target.slice(root.length + 1))
}

/** Path candidates from a file tool's input, in precedence order. */
function candidates(call: ToolCall): string[] {
  if (!FILE_TOOLS.has(call.name)) return []
  const input = call.input
  if (input && typeof input === 'object') {
    const values: string[] = []
    for (const key of ['filePath', 'path', 'file']) {
      const value = (input as Record<string, unknown>)[key]
      if (typeof value === 'string') values.push(value)
    }
    return values
  }
  return typeof input === 'string' ? [input] : []
}

/**
 * The workspace-relative file a tool call acted on, when one is unambiguous.
 *
 * Live OpenCode read/edit/write calls carry `{path: "/abs/inside/workspace"}`,
 * so absolute paths are mapped through the thread's workspace; paths outside
 * it (and traversal, directories, commands) yield null and no Open button.
 */
export function filePathFromToolCall(
  call: ToolCall,
  workspace?: string,
): string | null {
  for (const candidate of candidates(call)) {
    if (candidate.startsWith('/')) {
      if (!workspace) continue
      const relative = relativeToWorkspace(candidate, workspace)
      if (relative !== null) return relative
      continue
    }
    const relative = cleanRelative(candidate)
    if (relative !== null) return relative
  }
  return null
}
