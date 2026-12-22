/** Read-only file viewer with a header and a CodeMirror body. */
import { type ReactNode } from 'react'
import { CodeMirrorView } from './CodeMirrorView'

export interface FileViewerFile {
  path: string
  content: string
  size: number
  binary: boolean
  too_large: boolean
}

interface FileViewerProps {
  file: FileViewerFile | null
  loading?: boolean
  error?: string | null
  line?: number
  canShowDiff?: boolean
  onShowDiff?: () => void
  onRetry?: () => void
}

/** Human-readable byte count for the header and the too-large notice. */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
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
        <CodeMirrorView path={file.path} content={file.content} line={line} />
      )}
    </div>
  )
}
