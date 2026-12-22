/** Guards the read-only CodeMirror mount: one view, real doc, anchor line. */
import { StrictMode } from 'react'
import { beforeEach, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import { CodeMirrorView } from './CodeMirrorView'

beforeEach(cleanup)

const docLines = (container: HTMLElement): number =>
  EditorView.findFromDOM(container.querySelector('.cm-content')!)!.state.doc.lines

it('renders one CM6 line per document line', () => {
  const { container } = render(
    <CodeMirrorView path="a.py" content={'print(1)\nprint(2)\n'} />,
  )
  expect(container.querySelector('.cm-editor')).not.toBeNull()
  expect(docLines(container)).toBe(2)
})

it('renders a single line for empty content', () => {
  const { container } = render(<CodeMirrorView path="a.txt" content="" />)
  expect(docLines(container)).toBe(1)
})

it('does not add a line for a CRLF terminated file', () => {
  const { container } = render(
    <CodeMirrorView path="a.txt" content={'a\r\nb\r\n'} />,
  )
  expect(docLines(container)).toBe(2)
})

it('marks the anchor line and ignores an out-of-range line', () => {
  const { container, rerender } = render(
    <CodeMirrorView path="a.txt" content={'a\nb'} line={2} />,
  )
  expect(container.querySelectorAll('.cm-anchorLine')).toHaveLength(1)
  rerender(<CodeMirrorView path="a.txt" content={'a\nb'} line={9} />)
  expect(container.querySelectorAll('.cm-anchorLine')).toHaveLength(0)
})

it('is read-only and not editable', () => {
  const { container } = render(<CodeMirrorView path="a.txt" content="a" />)
  expect(container.querySelector('[contenteditable="true"]')).toBeNull()
})

it('mounts once under StrictMode', () => {
  const { container } = render(
    <StrictMode>
      <CodeMirrorView path="a.txt" content="a" />
    </StrictMode>,
  )
  expect(container.querySelectorAll('.cm-editor')).toHaveLength(1)
})
it('replaces the document when the file changes', () => {
  const { container, rerender } = render(
    <CodeMirrorView path="a.txt" content="a" />,
  )
  rerender(<CodeMirrorView path="b.txt" content={'x\ny'} />)
  expect(docLines(container)).toBe(2)
})
