/** File viewer with a header and a CodeMirror body, read-only by default and
 * editable on request; the header names a read-only file and mixed endings. */
import { type ReactNode } from 'react'
import { CodeMirrorView } from './CodeMirrorView'
import type { Eol } from '../lib/editBuffers'

export interface FileViewerFile {
  path: string
  content: string
  size: number
  binary: boolean
  too_large: boolean
  writable: boolean
  /** Why a save is refused: "binary", "too_large" or "symlink"; else null. */
  read_only_reason: string | null
}

interface FileViewerProps {
  file: FileViewerFile | null
  loading?: boolean
  error?: string | null
  line?: number
  canShowDiff?: boolean
  onShowDiff?: () => void
  onRetry?: () => void
  /** Mounts the body editable; false keeps the read-only viewer. */
  editable?: boolean
  /** Bump to replace an editable body without reporting it as an edit. */
  reloadToken?: number
  /** The file's endings as read before normalisation. */
  eol?: Eol
  /** The ending a `mixed` file saves with; absent means LF, as in the store. */
  dominantEol?: 'lf' | 'crlf'
  onChange?: (text: string) => void
  onSave?: () => void
}

/** Human-readable byte count for the header and the too-large notice. */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** The read-only hint's tooltip: the server's reason, or a plain "read only". */
function readOnlyTitle(reason: string | null): string {
  return reason !== null && reason !== '' ? reason : 'read only'
}

function Message({ children }: { children: ReactNode }) {
  return (
    <div
      className="flex min-h-0 flex-1 items-center justify-center px-[var(--space-4)] py-[var(--space-8)] text-sm"
      style={{ color: 'var(--ink-muted)' }}
    >
      {children}
    </div>
  )
}

export function FileViewer({
  file,
  loading = false,
  error = null,
  line,
  canShowDiff = false,
  onShowDiff,
  onRetry,
  editable = false,
  reloadToken,
  eol,
  dominantEol,
  onChange,
  onSave,
}: FileViewerProps) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {file !== null && (
        <header
          className="flex flex-none items-center gap-[var(--space-2)] border-b px-[var(--space-3)] py-[var(--space-2)]"
          style={{ borderColor: 'var(--edge)' }}
        >
          <span
            className="min-w-0 truncate font-mono text-xs"
            title={file.path}
            style={{ color: 'var(--ink)' }}
          >
            {file.path}
          </span>
          <span
            className="ml-auto flex-none text-[0.7rem]"
            style={{ color: 'var(--ink-faint)' }}
          >
            {formatBytes(file.size)}
          </span>
          {!editable && !file.writable && !file.binary && !file.too_large && (
            <span
              title={readOnlyTitle(file.read_only_reason)}
              style={{ color: 'var(--ink-faint)' }}
              className="flex-none text-[0.7rem]"
            >
              read-only
            </span>
          )}
          {eol === 'mixed' && (
            <span
              className="flex-none text-[0.7rem]"
              style={{ color: 'var(--ink-faint)' }}
            >
              mixed line endings — saving will use{' '}
              {dominantEol === 'crlf' ? 'CRLF' : 'LF'}
            </span>
          )}
          {canShowDiff && (
            <button
              type="button"
              className="flex-none rounded-[var(--radius-sm)] px-[var(--space-1)] py-[1px] text-xs"
              style={{ color: 'var(--ink-faint)' }}
              onClick={onShowDiff}
            >
              Diff
            </button>
          )}
        </header>
      )}
      {loading ? (
        <Message>Loading…</Message>
      ) : error !== null ? (
        <Message>
          <span className="flex flex-col items-center gap-[var(--space-2)]">
            <span>{error}</span>
            {onRetry !== undefined && (
              <button
                type="button"
                onClick={onRetry}
                className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
                style={{ borderColor: 'var(--edge)', color: 'var(--accent)' }}
              >
                Retry
              </button>
            )}
          </span>
        </Message>
      ) : file === null ? (
        <Message>Select a file</Message>
      ) : file.binary ? (
        <Message>Preview not available</Message>
      ) : file.too_large ? (
        <Message>File is too large to preview: {formatBytes(file.size)}</Message>
      ) : (
        <CodeMirrorView
          path={file.path}
          content={file.content}
          line={line}
          editable={editable}
          reloadToken={reloadToken}
          onChange={onChange}
          onSave={onSave}
        />
      )}
    </div>
  )
}
