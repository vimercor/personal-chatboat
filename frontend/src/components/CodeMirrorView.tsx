/**
 * Read-only CodeMirror 6 document view.
 *
 * One `EditorView` for the file's lifetime; a new file replaces the whole
 * state (the one case where dropping history is correct, and it lets the
 * language extension be chosen at construction instead of via a compartment).
 */
import { useEffect, useRef } from 'react'
import {
  EditorState,
  StateEffect,
  StateField,
  type Extension,
} from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  highlightActiveLineGutter,
  lineNumbers,
} from '@codemirror/view'
import { syntaxHighlighting } from '@codemirror/language'
import { languageForPath } from '../lib/cmLanguage'
import { cmHighlight, cmTheme } from '../lib/cmTheme'

export interface CodeMirrorViewProps {
  path: string
  content: string
  line?: number
}

/** Marks the line a chat message pointed at. */
export const setAnchor = StateEffect.define<number | null>()

const anchorField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let next = decorations.map(transaction.changes)
    for (const effect of transaction.effects) {
      if (!effect.is(setAnchor)) continue
      next = Decoration.none
      if (effect.value !== null) {
        const total = transaction.state.doc.lines
        const line = transaction.state.doc.line(Math.min(effect.value, total))
        next = Decoration.set([
          Decoration.line({ class: 'cm-anchorLine' }).range(line.from),
        ])
      }
    }
    return next
  },
  provide: (field) => EditorView.decorations.from(field),
})

/** The extension set for one read-only file. No `basicSetup`: it would add
 * autocompletion, a fold gutter and a drawn caret to a viewer. */
function extensionsFor(path: string): Extension[] {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    syntaxHighlighting(cmHighlight),
    cmTheme,
    languageForPath(path),
    anchorField,
    EditorView.contentAttributes.of({ 'aria-label': path }),
  ]
}

/** A single trailing newline terminates the last line rather than starting a
 * new one — the same rule the old `splitLines` viewer used. */
function viewerDoc(content: string): string {
  return content.endsWith('\n') ? content.slice(0, -1) : content
}

function stateFor(path: string, content: string): EditorState {
  return EditorState.create({ doc: viewerDoc(content), extensions: extensionsFor(path) })
}

function applyAnchor(view: EditorView, line: number | undefined): void {
  const total = view.state.doc.lines
  if (line !== undefined && line >= 1 && line <= total) {
    const from = view.state.doc.line(line).from
    view.dispatch({
      effects: [
        setAnchor.of(line),
        EditorView.scrollIntoView(from, { y: 'center' }),
      ],
    })
    return
  }
  view.dispatch({ effects: setAnchor.of(null) })
}

export function CodeMirrorView({ path, content, line }: CodeMirrorViewProps) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)

  // Recreated only when the file changes; `destroy` removes the DOM, so a
  // StrictMode double-mount leaves exactly one editor behind.
  useEffect(() => {
    const parent = host.current
    if (parent === null) return
    const created = new EditorView({ parent, state: stateFor(path, content) })
    view.current = created
    applyAnchor(created, line)
    return () => {
      created.destroy()
      view.current = null
    }
    // `line` is applied by the effect below; a file swap re-anchors there too.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, content])

  useEffect(() => {
    const current = view.current
    if (current !== null) applyAnchor(current, line)
  }, [path, content, line])

  return (
    <div
      ref={host}
      data-testid="file-viewer-scroll"
      className="flex min-h-0 flex-1 overflow-auto font-mono text-xs"
    />
  )
}
