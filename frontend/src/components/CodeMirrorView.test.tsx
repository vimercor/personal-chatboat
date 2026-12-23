/** Guards the read-only CodeMirror mount: one view, real doc, anchor line,
 * and the editable mount's typing, Mod-s and reload behaviour. */
import { StrictMode } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { EditorView } from '@codemirror/view'
import { CodeMirrorView } from './CodeMirrorView'

beforeEach(cleanup)

const docLines = (container: HTMLElement): number =>
  EditorView.findFromDOM(container.querySelector('.cm-content')!)!.state.doc.lines

const docText = (container: HTMLElement): string =>
  EditorView.findFromDOM(container.querySelector('.cm-content')!)!.state.doc.toString()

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

it('types into an editable view and reports the text', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  const { container } = render(
    <CodeMirrorView path="a.py" content={'a\n'} editable onChange={onChange} />,
  )
  await user.click(container.querySelector('.cm-content')!)
  await user.keyboard('X')
  expect(onChange).toHaveBeenCalled()
  expect(onChange.mock.lastCall?.[0]).toContain('X')
  expect(docText(container)).toContain('X')
})

it('saves on Mod-s only when editable', async () => {
  const user = userEvent.setup()
  const onSave = vi.fn()
  const editable = render(
    <CodeMirrorView path="a.py" content={'a\n'} editable onSave={onSave} />,
  )
  await user.click(editable.container.querySelector('.cm-content')!)
  await user.keyboard('{Control>}s{/Control}')
  expect(onSave).toHaveBeenCalledTimes(1)
  editable.unmount()

  const readOnlySave = vi.fn()
  const readOnly = render(
    <CodeMirrorView path="a.py" content={'a\n'} onSave={readOnlySave} />,
  )
  await user.click(readOnly.container.querySelector('.cm-content')!)
  await user.keyboard('{Control>}s{/Control}')
  expect(readOnlySave).not.toHaveBeenCalled()
  await user.keyboard('X')
  expect(docText(readOnly.container)).toBe('a')
})

it('does not report a mount or a reload as an edit, and reloads the doc', () => {
  const onChange = vi.fn()
  const { container, rerender } = render(
    <CodeMirrorView
      path="a.py"
      content="one"
      editable
      reloadToken={0}
      onChange={onChange}
    />,
  )
  expect(onChange).not.toHaveBeenCalled()
  rerender(
    <CodeMirrorView
      path="a.py"
      content="two"
      editable
      reloadToken={1}
      onChange={onChange}
    />,
  )
  expect(docText(container)).toBe('two')
  expect(onChange).not.toHaveBeenCalled()
})

it('drops undo history when a reload swaps the document', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  const { container, rerender } = render(
    <CodeMirrorView
      path="a.py"
      content="one"
      editable
      reloadToken={0}
      onChange={onChange}
    />,
  )
  await user.click(container.querySelector('.cm-content')!)
  await user.keyboard('X')
  expect(docText(container)).toContain('X')
  onChange.mockClear()
  rerender(
    <CodeMirrorView
      path="a.py"
      content="two"
      editable
      reloadToken={1}
      onChange={onChange}
    />,
  )
  expect(docText(container)).toBe('two')
  expect(onChange).not.toHaveBeenCalled()
  await user.click(container.querySelector('.cm-content')!)
  await user.keyboard('{Control>}z{/Control}')
  expect(docText(container)).toBe('two')
  expect(onChange).not.toHaveBeenCalled()
})

it('skips a reload whose text already matches the document', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  const onSave = vi.fn()
  const { container, rerender } = render(
    <CodeMirrorView
      path="a.py"
      content="a"
      editable
      reloadToken={0}
      onChange={onChange}
      onSave={onSave}
    />,
  )
  await user.click(container.querySelector('.cm-content')!)
  await user.keyboard('X')
  const typed = docText(container)
  expect(typed).not.toBe('a')
  onChange.mockClear()
  // The store hands the pane back its own text, so a reload carrying the same
  // text must leave both the document and its undo history untouched.
  rerender(
    <CodeMirrorView
      path="a.py"
      content={typed}
      editable
      reloadToken={1}
      onChange={onChange}
      onSave={onSave}
    />,
  )
  expect(docText(container)).toBe(typed)
  expect(onChange).not.toHaveBeenCalled()
  await user.click(container.querySelector('.cm-content')!)
  await user.keyboard('{Control>}s{/Control}')
  expect(onSave).toHaveBeenCalledTimes(1)
  await user.keyboard('{Control>}z{/Control}')
  expect(docText(container)).toBe('a')
})

it('does not reseed an editable view when only content changes', async () => {  const user = userEvent.setup()
  const { container, rerender } = render(
    <CodeMirrorView path="a.py" content={'a\n'} editable />,
  )
  await user.click(container.querySelector('.cm-content')!)
  await user.keyboard('X')
  const typed = docText(container)
  rerender(<CodeMirrorView path="a.py" content={'b\n'} editable />)
  expect(docText(container)).toBe(typed)
})

it('keeps the anchor line when a reload rebuilds the state', () => {
  const { container, rerender } = render(
    <CodeMirrorView path="a.txt" content={'a\nb'} line={2} editable />,
  )
  expect(container.querySelectorAll('.cm-anchorLine')).toHaveLength(1)
  rerender(
    <CodeMirrorView path="a.txt" content={'x\ny\nz'} line={2} editable reloadToken={1} />,
  )
  expect(docText(container)).toBe('x\ny\nz')
  expect(container.querySelectorAll('.cm-anchorLine')).toHaveLength(1)
})

it('keeps a read-only view read-only across a reload token bump', () => {
  const { container, rerender } = render(
    <CodeMirrorView path="a.txt" content="a" reloadToken={0} />,
  )
  rerender(<CodeMirrorView path="a.txt" content="b" reloadToken={1} />)
  expect(docText(container)).toBe('b')
  expect(container.querySelector('[contenteditable="true"]')).toBeNull()
})

it('keeps the view mounted when the save callback identity changes', async () => {
  const user = userEvent.setup()
  const first = vi.fn()
  const second = vi.fn()
  const { container, rerender } = render(
    <CodeMirrorView path="a.py" content={'a\n'} editable onSave={first} />,
  )
  const editor = container.querySelector('.cm-editor')
  rerender(
    <CodeMirrorView path="a.py" content={'a\n'} editable onSave={second} />,
  )
  expect(container.querySelector('.cm-editor')).toBe(editor)
  await user.click(container.querySelector('.cm-content')!)
  await user.keyboard('{Control>}s{/Control}')
  expect(second).toHaveBeenCalledTimes(1)
  expect(first).not.toHaveBeenCalled()
})
