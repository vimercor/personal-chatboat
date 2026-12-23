/** The line endings a server file uses, as read before normalisation. */
export type Eol = 'lf' | 'crlf' | 'mixed'

export interface EditBuffer {
  /** The editor's text, LF-normalised and without the final newline. */
  text: string
  /** `text` as it was loaded or last saved; equal text means no unsaved edit. */
  savedText: string
  /** The revision of the file on disk when the buffer was loaded or saved. */
  revision: string | null
  eol: Eol
  finalNewline: boolean
  /** The ending a `mixed` file saves with: the more frequent one, LF on a tie.
   * Absent on buffers built by hand, where `mixed` falls back to LF. */
  dominantEol?: 'lf' | 'crlf'
}

function countEndings(content: string): { crlf: number; lf: number } {
  let crlf = 0
  let lf = 0
  for (let index = 0; index < content.length; index++) {
    if (content[index] !== '\n') continue
    if (index > 0 && content[index - 1] === '\r') crlf++
    else lf++
  }
  return { crlf, lf }
}

export function detectEol(content: string): Eol {
  const { crlf, lf } = countEndings(content)
  if (crlf > 0 && lf > 0) return 'mixed'
  return crlf > 0 ? 'crlf' : 'lf'
}

/** Loads server content the way `viewerDoc` reads it: one trailing newline
 * terminates the last line rather than starting a new one. CRLF is normalised
 * to LF so a save can put it back without doubling carriage returns. */
export function bufferFromServer(content: string, revision: string | null): EditBuffer {
  const eol = detectEol(content)
  const normalised = content.replace(/\r\n/g, '\n')
  const finalNewline = normalised.endsWith('\n')
  const text = finalNewline ? normalised.slice(0, -1) : normalised

  let dominantEol: 'lf' | 'crlf' | undefined
  if (eol === 'mixed') {
    const { crlf, lf } = countEndings(content)
    dominantEol = crlf > lf ? 'crlf' : 'lf'
  }

  return { text, savedText: text, revision, eol, finalNewline, dominantEol }
}

/** The bytes to PUT for this buffer: its own endings, and its final newline
 * only when the file had one. */
export function savePayload(buffer: EditBuffer): string {
  const crlf =
    buffer.eol === 'crlf' || (buffer.eol === 'mixed' && buffer.dominantEol === 'crlf')
  const ending = crlf ? '\r\n' : '\n'
  const body = crlf ? buffer.text.replace(/\n/g, '\r\n') : buffer.text
  return buffer.finalNewline ? `${body}${ending}` : body
}

export function isDirty(buffer: EditBuffer | undefined): boolean {
  return buffer !== undefined && buffer.text !== buffer.savedText
}

/** Memory only: unsaved text is never put in `localStorage` or logged. */
const buffers = new Map<string, EditBuffer>()

/** Paths cannot contain a NUL byte, so the thread id cannot be confused with
 * the start of a path. */
export function bufferKey(threadId: number, path: string): string {
  return `${threadId}\u0000${path}`
}

export function readBuffer(threadId: number, path: string): EditBuffer | undefined {
  return buffers.get(bufferKey(threadId, path))
}

export function writeBuffer(threadId: number, path: string, buffer: EditBuffer): void {
  buffers.set(bufferKey(threadId, path), buffer)
}

export function dropBuffer(threadId: number, path: string): void {
  buffers.delete(bufferKey(threadId, path))
}

/** Forgets every buffer of a deleted thread, so its unsaved text cannot keep
 * the reload prompt alive for a thread the user can no longer reach. The NUL
 * separator keeps thread 1 from sweeping thread 12's buffers. */
export function dropThreadBuffers(threadId: number): void {
  const prefix = `${threadId}\u0000`
  for (const key of [...buffers.keys()]) {
    if (key.startsWith(prefix)) buffers.delete(key)
  }
}

export function dirtyPaths(threadId: number): string[] {
  const prefix = `${threadId}\u0000`
  const paths: string[] = []
  for (const [key, buffer] of buffers) {
    if (key.startsWith(prefix) && isDirty(buffer)) paths.push(key.slice(prefix.length))
  }
  return paths
}

/** True when any thread holds unsaved text. The reload guard spans threads:
 * the text a reload would lose is not only the active thread's. */
export function hasDirtyBuffers(): boolean {
  for (const buffer of buffers.values()) {
    if (isDirty(buffer)) return true
  }
  return false
}

/** Test-only reset. */
export function clearBuffers(): void {
  buffers.clear()
}
