/** Unified diff of one changed file, with a File/Diff header toggle. */
import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { EditorState } from '@codemirror/state'
import { EditorView, lineNumbers } from '@codemirror/view'
import { syntaxHighlighting } from '@codemirror/language'
import { unifiedMergeView } from '@codemirror/merge'
import {
  buildSides,
  parsePatch,
  type DiffLine,
  type DiffKind,
} from '../lib/diff'
import { languageForPath } from '../lib/cmLanguage'
import { cmHighlight, cmTheme } from '../lib/cmTheme'

interface DiffViewProps {
  path: string
  patch: string | null
  loading?: boolean
  error?: string | null
  truncated?: boolean
  deleted?: boolean
  canShowFile?: boolean
  onShowFile?: () => void
  onRetry?: () => void
}

const LINE_HEIGHT_REM = 1.5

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

/** The +/- marker in the sticky gutter; prose rows keep it blank. */
function gutterMark(kind: DiffKind): string {
  if (kind === 'add') return '+'
  if (kind === 'del') return '-'
  return ' '
}

function rowBackground(kind: DiffKind): string {
  if (kind === 'add') return 'var(--diff-add-soft)'
  if (kind === 'del') return 'var(--diff-del-soft)'
  return 'transparent'
}

function gutterColor(kind: DiffKind): string {
  if (kind === 'add') return 'var(--diff-add)'
  if (kind === 'del') return 'var(--diff-del)'
  return 'var(--ink-faint)'
}

function textColor(kind: DiffKind): string {
  if (kind === 'add') return 'var(--diff-add)'
  if (kind === 'del') return 'var(--diff-del)'
  if (kind === 'context') return 'var(--ink)'
  return 'var(--ink-muted)'
}

/** A gutter background that hides horizontally scrolling text underneath. */
function gutterBackground(kind: DiffKind): string {
  if (kind === 'add') return 'var(--diff-add-soft)'
  if (kind === 'del') return 'var(--diff-del-soft)'
  return 'var(--bg)'
}

function DiffBody({ patch }: { patch: string }) {
  const lines: DiffLine[] = parsePatch(patch)
  const textual = lines.some(
    (line) =>
      line.kind === 'hunk' ||
      line.kind === 'add' ||
      line.kind === 'del' ||
      line.kind === 'context',
  )

  return (
    <div
      data-testid="diff-scroll"
      className="min-h-0 flex-1 overflow-auto font-mono text-xs"
      style={{ lineHeight: `${LINE_HEIGHT_REM}rem` }}
    >
      <div className="w-max min-w-full">
        {lines.map((line, index) => (
          <div
            key={index}
            data-kind={line.kind}
            className="flex whitespace-pre"
            style={{ backgroundColor: rowBackground(line.kind) }}
          >
            <span
              aria-hidden="true"
              className="sticky left-0 z-10 w-[1.5rem] flex-none select-none text-center"
              style={{
                color: gutterColor(line.kind),
                backgroundColor: gutterBackground(line.kind),
              }}
            >
              {gutterMark(line.kind)}
            </span>
            <span
              className="pr-[var(--space-3)]"
              style={{ color: textColor(line.kind) }}
            >
              {line.text}
            </span>
          </div>
        ))}
        {!textual && (
          <p
            className="px-[var(--space-3)] py-[var(--space-2)] text-sm"
            style={{ color: 'var(--ink-faint)' }}
          >
            No textual changes
          </p>
        )}
      </div>
    </div>
  )
}

/** CM6 merge view over the two documents rebuilt from the patch. */
function MergeBody({
  path,
  sides,
}: {
  path: string
  sides: { original: string; current: string }
}) {
  const host = useRef<HTMLDivElement>(null)
  const { original, current } = sides

  useEffect(() => {
    const parent = host.current
    if (parent === null) return
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: current,
        extensions: [
          lineNumbers(),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          syntaxHighlighting(cmHighlight),
          cmTheme,
          languageForPath(path),
          unifiedMergeView({
            original,
            mergeControls: false,
            gutter: true,
            highlightChanges: true,
          }),
        ],
      }),
    })
    return () => view.destroy()
  }, [path, original, current])

  return (
    <div
      ref={host}
      data-testid="diff-scroll"
      className="min-h-0 flex-1 overflow-auto font-mono text-xs"
    />
  )
}

export function DiffView({
  path,
  patch,
  loading = false,
  error = null,
  truncated = false,
  deleted = false,
  canShowFile = true,
  onShowFile,
  onRetry,
}: DiffViewProps) {
  // The merge view compares one reconstructed window, so it is only honest for
  // a single-hunk patch with no file-mode rows — those carry no text and would
  // vanish — and only when the text really differs: a CRLF or final-newline
  // change strips to identical sides, which belongs to the row renderer.
  const sides = useMemo(() => {
    if (patch === null || truncated) return null
    const rows = parsePatch(patch)
    if (rows.some((row) => row.kind === 'meta')) return null
    if (rows.filter((row) => row.kind === 'hunk').length !== 1) return null
    const built = buildSides(patch)
    if (built === null || built.original === built.current) return null
    return built
  }, [patch, truncated])

  return (
    <section
      role="region"
      aria-label={`Diff of ${path}`}
      className="flex h-full min-h-0 flex-col"
    >
      <header
        className="flex flex-none items-center gap-[var(--space-2)] border-b px-[var(--space-3)] py-[var(--space-2)]"
        style={{ borderColor: 'var(--edge)' }}
      >
        <span
          className="min-w-0 truncate font-mono text-xs"
          title={path}
          style={{ color: 'var(--ink)' }}
        >
          {path}
        </span>
        {deleted && (
          <span
            className="flex-none text-[0.7rem]"
            style={{ color: 'var(--ink-faint)' }}
          >
            deleted
          </span>
        )}
        {canShowFile && (
          <button
            type="button"
            className="ml-auto flex-none rounded-[var(--radius-sm)] px-[var(--space-1)] py-[1px] text-xs"
            style={{ color: 'var(--ink-faint)' }}
            onClick={onShowFile}
          >
            File
          </button>
        )}
      </header>
      {truncated && (
        <p
          className="flex-none border-b px-[var(--space-3)] py-[var(--space-1)] text-[0.7rem]"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink-faint)' }}
        >
          Patch truncated at 512 KiB
        </p>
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
      ) : patch === null ? null : sides !== null ? (
        <MergeBody path={path} sides={sides} />
      ) : (
        <DiffBody patch={patch} />
      )}
    </section>
  )
}
