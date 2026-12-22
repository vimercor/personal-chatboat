/** Classifies the lines of a git unified diff for the diff view. */

export type DiffKind = 'meta' | 'hunk' | 'add' | 'del' | 'context' | 'note'

export interface DiffLine {
  kind: DiffKind
  text: string
}

/** Header lines that carry no value once the patch is already scoped. */
const DROPPED_PREFIXES = ['diff --git ', 'index ']

/** File header lines; they are only headers before a section's first hunk. */
const FILE_HEADER_PREFIXES = ['--- ', '+++ ']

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

/** Hunk header: `@@ -a,b +c,d @@`; an omitted count means 1. */
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/** Drop the row marker (`+`, `-`, ` `) and any CRLF leftover from the patch. */
function lineText(text: string, marker: '+' | '-' | ' '): string {
  const body = text.startsWith(marker) ? text.slice(1) : text
  return body.endsWith('\r') ? body.slice(0, -1) : body
}

/**
 * Rebuild the two documents a merge view compares from one unified patch.
 *
 * The result covers the hunks only: unchanged text between hunks is not in the
 * patch, so both sides are windows, not whole files. `null` means the patch
 * cannot be trusted (no hunk, or a hunk with fewer lines than its header
 * declares — what a truncated patch looks like); callers fall back to rows.
 */
export function buildSides(
  patch: string,
): { original: string; current: string } | null {
  const rows = parsePatch(patch)
  const original: string[] = []
  const current: string[] = []
  let sawHunk = false
  let index = 0
  while (index < rows.length) {
    const row = rows[index]
    if (row.kind !== 'hunk') {
      index += 1
      continue
    }
    const header = HUNK_HEADER.exec(row.text)
    if (header === null) return null
    const oldCount = header[2] === undefined ? 1 : Number(header[2])
    const newCount = header[4] === undefined ? 1 : Number(header[4])
    sawHunk = true
    index += 1
    let oldSeen = 0
    let newSeen = 0
    while (index < rows.length && rows[index].kind !== 'hunk') {
      const body = rows[index]
      if (body.kind === 'del') {
        original.push(lineText(body.text, '-'))
        oldSeen += 1
      } else if (body.kind === 'add') {
        current.push(lineText(body.text, '+'))
        newSeen += 1
      } else if (body.kind === 'context') {
        const text = lineText(body.text, ' ')
        original.push(text)
        current.push(text)
        oldSeen += 1
        newSeen += 1
      } else if (body.kind !== 'meta' && body.kind !== 'note') {
        return null
      }
      index += 1
    }
    if (oldSeen !== oldCount || newSeen !== newCount) return null
  }
  if (!sawHunk) return null
  return { original: original.join('\n'), current: current.join('\n') }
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
  // `--- ` and `+++ ` are file headers only while no hunk has started; inside
  // a hunk they are body lines whose content begins with `-- ` or `++ `.
  let inHunk = false
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      inHunk = false
      continue
    }
    if (DROPPED_PREFIXES.some((prefix) => line.startsWith(prefix))) continue
    if (
      !inHunk &&
      FILE_HEADER_PREFIXES.some((prefix) => line.startsWith(prefix))
    ) {
      continue
    }
    if (META_PREFIXES.some((prefix) => line.startsWith(prefix))) {
      rows.push({ kind: 'meta', text: line })
      continue
    }
    const kind = classify(line)
    if (kind === 'hunk') inHunk = true
    rows.push({ kind, text: line })
  }
  return rows
}
