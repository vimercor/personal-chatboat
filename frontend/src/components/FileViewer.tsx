/** Read-only file viewer with a sticky line-number gutter and line anchor. */
import { useEffect, useRef, type ReactNode } from 'react'
import { highlightCode, languageForPath } from '../lib/highlight'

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

const LINE_HEIGHT_REM = 1.5

/** Human-readable byte count for the header and the too-large notice. */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Split into numbered lines; one trailing newline does not add a line. */
function splitLines(content: string): string[] {
  const lines = content.split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    return lines.slice(0, -1)
  }
  return lines
}

/** Resolve the rendered line height in px, falling back to the rem constant. */
function lineHeightPx(container: HTMLElement): number {
  const computed = getComputedStyle(container).lineHeight
  const parsed = Number.parseFloat(computed)
  if (Number.isFinite(parsed) && computed.trim().endsWith('px')) return parsed
  const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
  return LINE_HEIGHT_REM * (Number.isFinite(root) ? root : 16)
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

function CodeBody({ file, line }: { file: FileViewerFile; line?: number }) {
  const lines = splitLines(file.content)
  const language = languageForPath(file.path)
  const highlighted = highlightCode(file.content, language)
  const marked =
    line !== undefined && line >= 1 && line <= lines.length ? line : null
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (marked === null) return
    const container = scrollRef.current
    if (container === null) return
    const lineHeight = lineHeightPx(container)
    const top =
      (marked - 1) * lineHeight + lineHeight / 2 - container.clientHeight / 2
    container.scrollTop = Math.max(0, top)
  }, [file.path, marked])

  return (
    <div
      ref={scrollRef}
      data-testid="file-viewer-scroll"
      className="flex min-h-0 flex-1 overflow-auto font-mono text-xs"
      style={{ lineHeight: `${LINE_HEIGHT_REM}rem` }}
    >
      <div
        aria-hidden="true"
        className="sticky left-0 z-10 flex-none select-none border-r px-[var(--space-2)] text-right"
        style={{
          borderColor: 'var(--edge)',
          backgroundColor: 'var(--sidebar)',
          color: 'var(--ink-faint)',
        }}
      >
        {lines.map((_, index) => (
          <div
            key={index}
            data-testid="line-number"
            className="h-[1.5rem] leading-[1.5rem]"
          >
            {index + 1}
          </div>
        ))}
      </div>
      <div className="relative w-max min-w-full flex-none">
        {marked !== null && (
          <div
            data-testid="line-highlight"
            data-line={marked}
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 h-[1.5rem]"
            style={{
              top: `${(marked - 1) * LINE_HEIGHT_REM}rem`,
              backgroundColor: 'var(--accent-soft)',
            }}
          />
        )}
        <pre
          className="relative m-0 whitespace-pre px-[var(--space-3)] py-0"
          style={{ color: 'var(--ink)' }}
        >
          {highlighted === null ? (
            <code>{file.content}</code>
          ) : (
            <code
              className={`hljs${language === null ? '' : ` language-${language}`}`}
              dangerouslySetInnerHTML={{ __html: highlighted }}
            />
          )}
        </pre>
      </div>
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
        <CodeBody file={file} line={line} />
      )}
    </div>
  )
}
