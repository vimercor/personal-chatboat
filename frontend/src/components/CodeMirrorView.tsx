/**
 * CodeMirror 6 document view, read-only by default and editable on request.
 *
 * Read-only keeps the viewer's rule: one `EditorView` per text, replaced whole
 * when the file or its content changes. An editable view lives for the file's
 * lifetime (typing must not remount it), takes its seed text from `content`
 * once, and swaps the document only when `reloadToken` changes.
 */
import { useEffect, useRef, type RefObject } from 'react'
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
  keymap,
  lineNumbers,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { syntaxHighlighting } from '@codemirror/language'
import { languageForPath } from '../lib/cmLanguage'
import { cmHighlight, cmTheme } from '../lib/cmTheme'

export interface CodeMirrorViewProps {
  path: string
  content: string
  line?: number
  /** Mounts an editable editor with history and Mod-s instead of a viewer. */
  editable?: boolean
  /** Bump to replace an editable document without reporting it as an edit. */
  reloadToken?: number
  onChange?: (text: string) => void
  onSave?: () => void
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

/** The callbacks, read through a ref so a new identity never remounts. */
interface EditCallbacks {
  onChange?: (text: string) => void
  onSave?: () => void
}

/** Editing extras: undo history, the usual keys and Mod-s. No `basicSetup`:
 * it would add autocompletion, a fold gutter and lint to a text editor. */
function editExtensions(callbacks: RefObject<EditCallbacks>): Extension[] {
  return [
    history(),
    keymap.of([
      ...defaultKeymap,
      ...historyKeymap,
      {
        key: 'Mod-s',
        run: () => {
          callbacks.current.onSave?.()
          return true
        },
      },
    ]),
    EditorView.updateListener.of((update) => {
      if (!update.docChanged) return
      callbacks.current.onChange?.(update.state.doc.toString())
    }),
  ]
}

/** The extension set for one file. The read-only branch is the viewer it has
 * always been: no keymap, no history. */
function extensionsFor(
  path: string,
  editable: boolean,
  callbacks: RefObject<EditCallbacks>,
): Extension[] {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    EditorState.readOnly.of(!editable),
    EditorView.editable.of(editable),
    syntaxHighlighting(cmHighlight),
    cmTheme,
    languageForPath(path),
    anchorField,
    EditorView.contentAttributes.of({ 'aria-label': path }),
    ...(editable ? editExtensions(callbacks) : []),
  ]
}

/** A single trailing newline terminates the last line rather than starting a
 * new one — the same rule the old `splitLines` viewer used. CRLF endings are
 * handled too: CodeMirror would otherwise read the leftover `\r` as a break. */
function viewerDoc(content: string): string {
  return content.replace(/\r?\n$/, '')
}

function stateFor(
  path: string,
  content: string,
  editable: boolean,
  callbacks: RefObject<EditCallbacks>,
): EditorState {
  return EditorState.create({
    doc: viewerDoc(content),
    extensions: extensionsFor(path, editable, callbacks),
  })
}

function mountView(
  parent: HTMLElement,
  view: RefObject<EditorView | null>,
  state: EditorState,
): () => void {
  const created = new EditorView({ parent, state })
  view.current = created
  return () => {
    created.destroy()
    view.current = null
  }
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

export function CodeMirrorView({
  path,
  content,
  line,
  editable = false,
  reloadToken = 0,
  onChange,
  onSave,
}: CodeMirrorViewProps) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const callbacks = useRef<EditCallbacks>({ onChange, onSave })

  useEffect(() => {
    callbacks.current = { onChange, onSave }
  })

  // The viewer is recreated whenever its text changes, as it always was.
  // `destroy` removes the DOM, so a StrictMode double-mount leaves exactly one
  // editor behind.
  useEffect(() => {
    const parent = host.current
    if (parent === null || editable) return
    return mountView(parent, view, stateFor(path, content, false, callbacks))
  }, [path, content, editable])

  // An editable view is remounted only for a new file or mode; `content` seeds
  // the document and later edits live in the view, reported through `onChange`.
  useEffect(() => {
    const parent = host.current
    if (parent === null || !editable) return
    return mountView(parent, view, stateFor(path, content, true, callbacks))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, editable])

  // A reload swaps the whole document without looking like the user's edit, so
  // a freshly reloaded file does not read as dirty. It rebuilds the state
  // rather than dispatching, which drops the undo history at this base change:
  // otherwise one Mod-z would restore the text the user chose to discard, and
  // that undo would report itself as an edit. `setState` is not a transaction,
  // so the update listener stays silent. Identical text is skipped, so the
  // effect is silent on mount and a same-text reload keeps edits and history.
  // Read-only is left exactly as it was: it already recreates on `content`.
  useEffect(() => {
    const current = view.current
    if (current === null || !editable) return
    if (viewerDoc(content) === current.state.doc.toString()) return
    current.setState(stateFor(path, content, true, callbacks))
    // The rebuild recreates `anchorField`; re-apply the line the caller asked for.
    applyAnchor(current, line)
    // Only `reloadToken` reseeds the document; `content` changes are not reloads.
    // `line` is read at the moment of the swap, not a reseed trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadToken, editable])

  // The anchor is applied by the effect below, which also runs after the mount.
  useEffect(() => {
    const current = view.current
    if (current !== null && !editable) applyAnchor(current, line)
  }, [path, content, line, editable])

  // In an editable view a keystroke changes `content`; that must not scroll.
  useEffect(() => {
    const current = view.current
    if (current !== null && editable) applyAnchor(current, line)
  }, [path, line, editable])

  return (
    <div
      ref={host}
      data-testid="file-viewer-scroll"
      className="min-h-0 flex-1 overflow-hidden font-mono text-xs"
    />
  )
}
