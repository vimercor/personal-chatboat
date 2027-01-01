import type { ToolCall } from '../types'

/** Tool-name words that identify a shell/terminal call. */
const SHELL_TOOL_WORDS = new Set(['bash', 'shell', 'sh', 'exec', 'terminal'])

/**
 * Split a tool name into lowercase word tokens. Separators (`_`, `-`, `:`,
 * `.`, spaces) and camelCase boundaries split tokens so prefixed names like
 * `mcp__bash` or `runShell` match, while `finish` or `share` do not.
 */
function toolNameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

/**
 * The shell command a settled tool call ran, or null when the call is not a
 * shell-like tool or carries no non-empty string `command`/`cmd` input.
 */
export function terminalCommand(call: ToolCall): string | null {
  if (!call || typeof call.name !== 'string') return null
  if (!toolNameWords(call.name.trim()).some((word) => SHELL_TOOL_WORDS.has(word))) {
    return null
  }
  const input = call.input
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return null
  }
  const record = input as Record<string, unknown>
  for (const key of ['command', 'cmd']) {
    const value = record[key]
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (trimmed) return trimmed
  }
  return null
}
