/** Unified diff of one changed file, with a File/Diff header toggle. */
import { useEffect, useRef, type ReactNode } from 'react'
import { EditorState } from '@codemirror/state'
import { EditorView, lineNumbers } from '@codemirror/view'
import { syntaxHighlighting } from '@codemirror/language'
import { unifiedMergeView } from '@codemirror/merge'
import {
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
  /** The file's text at HEAD, when the backend could read it whole. */
  head?: string | null
  /** The file's text on disk, when the backend could read it whole. */
  worktree?: string | null
  binary?: boolean
  sidesTruncated?: boolean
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
  if (kind === 'hunk') return 'var(--surface)'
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
  if (kind === 'hunk') return 'var(--surface)'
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
            className={`diff-row diff-row--${line.kind} flex whitespace-pre${
              line.kind === 'hunk' ? ' w-full' : ''
            }`}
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

/** A single trailing newline ends the last line instead of opening an empty
 * one, so the gutter counts the same lines the file viewer shows. */
function withoutFinalNewline(text: string): string {
  return text.replace(/\r?\n$/, '')
}

/** One merge view over the file's two whole documents. */
function MergeBody({
  path,
  head,
  worktree,
}: {
  path: string
  head: string
  worktree: string
}) {
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const parent = host.current
    if (parent === null) return
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: withoutFinalNewline(worktree),
        extensions: [
          lineNumbers(),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          syntaxHighlighting(cmHighlight),
          cmTheme,
          languageForPath(path),
          unifiedMergeView({
            original: withoutFinalNewline(head),
            mergeControls: false,
            gutter: true,
            highlightChanges: true,
            allowInlineDiffs: true,
            collapseUnchanged: { margin: 3, minSize: 4 },
          }),
        ],
      }),
    })
    return () => view.destroy()
  }, [path, head, worktree])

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
  head = null,
  worktree = null,
  binary = false,
  sidesTruncated = false,
  canShowFile = true,
  onShowFile,
  onRetry,
}: DiffViewProps) {
  // Whole-file comparison needs both sides intact: a missing side (deleted,
  // untracked), a binary file or an over-cap file keeps the row renderer, whose
  // patch already says what changed.
  const comparable =
    patch !== null &&
    !truncated &&
    !binary &&
    !sidesTruncated &&
    head !== null &&
    worktree !== null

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
      ) : patch === null ? null : comparable ? (
        <MergeBody path={path} head={head} worktree={worktree} />
      ) : (
        <DiffBody patch={patch} />
      )}
    </section>
  )
}
