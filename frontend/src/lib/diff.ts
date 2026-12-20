/** Classifies the lines of a git unified diff for the diff view. */

export type DiffKind = 'meta' | 'hunk' | 'add' | 'del' | 'context' | 'note'

export interface DiffLine {
  kind: DiffKind
  text: string
}

/** Header lines that carry no value once the patch is already scoped. */
const DROPPED_PREFIXES = ['diff --git ', 'index ', '--- ', '+++ ']

/** File-mode lines that describe the change rather than its text. */
const META_PREFIXES = [
  'new file mode ',
  'deleted file mode ',
  'old mode ',
  'new mode ',
]

function classify(line: string): DiffKind {
  // `@@` must be checked before the +/- prefixes: a hunk header never starts
  // with either. A backslash note is checked before the fallback meta rule.
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('\\')) return 'note'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  // An empty line is a context line whose leading space was trimmed by git.
  if (line === '' || line.startsWith(' ')) return 'context'
  return 'meta'
}

/**
 * Turn git's unified diff text into renderable rows.
 *
 * The file path is not part of the output; the caller renders it in a header.
 * A trailing newline (or a final newline-only line) adds no row.
 */
export function parsePatch(patch: string): DiffLine[] {
  if (patch === '') return []
  const lines = patch.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  const rows: DiffLine[] = []
  for (const line of lines) {
    if (DROPPED_PREFIXES.some((prefix) => line.startsWith(prefix))) continue
    if (META_PREFIXES.some((prefix) => line.startsWith(prefix))) {
      rows.push({ kind: 'meta', text: line })
      continue
    }
    rows.push({ kind: classify(line), text: line })
  }
  return rows
}
