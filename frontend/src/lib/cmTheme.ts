/**
 * CodeMirror theme and syntax colours, expressed only as the app's CSS
 * variables (`index.css`). No colour literals: `noRawColors.test.ts` enforces
 * it, and `data-theme` swaps the palette for every theme for free.
 */
import type { Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'

export const cmTheme: Extension = EditorView.theme({
  '&': {
    backgroundColor: 'var(--surface)',
    color: 'var(--ink)',
    height: '100%',
  },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: '1.5',
  },
  '.cm-editor': {
    height: '100%',
    width: '100%',
  },
  '.cm-content': {
    caretColor: 'var(--accent)',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--sidebar)',
    color: 'var(--ink-faint)',
    border: 'none',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'var(--accent-soft)',
    color: 'var(--ink-muted)',
  },
  '&.cm-focused .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--accent-soft)',
  },
  '.cm-anchorLine': {
    backgroundColor: 'var(--accent-soft)',
  },
  // The merge package ships `&light.cm-merge-b …` rules that outrank a plain
  // class selector, so these carry `!important` to keep the palette on tokens.
  '.cm-insertedLine, .cm-changedLine': {
    backgroundColor: 'var(--diff-add-soft) !important',
  },
  '.cm-deletedLine, .cm-deletedChunk': {
    backgroundColor: 'var(--diff-del-soft) !important',
  },
  '.cm-changedText': {
    background: 'var(--diff-add-soft) !important',
    color: 'var(--diff-add) !important',
  },
  '.cm-deletedText': {
    background: 'var(--diff-del-soft) !important',
    color: 'var(--diff-del) !important',
  },
  '.cm-changedLineGutter, .cm-deletedLineGutter': {
    background: 'var(--diff-add-soft) !important',
  },
})

export const cmHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--syntax-keyword)' },
  { tag: tags.string, color: 'var(--syntax-string)' },
  { tag: tags.number, color: 'var(--syntax-number)' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'var(--syntax-comment)', fontStyle: 'italic' },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    color: 'var(--syntax-function)',
  },
  { tag: [tags.typeName, tags.className], color: 'var(--syntax-type)' },
  { tag: tags.variableName, color: 'var(--syntax-variable)' },
  { tag: tags.standard(tags.name), color: 'var(--syntax-builtin)' },
  { tag: tags.meta, color: 'var(--syntax-meta)' },
])

/** The extension pair a view needs for colours. */
export const cmColors: Extension = [cmTheme, syntaxHighlighting(cmHighlight)]
