import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FileViewer } from './FileViewer'

const file = {
  path: 'dir with space/café.py',
  content: 'print(1)\nprint(2)\n',
  size: 18,
  binary: false,
  too_large: false,
  writable: true,
  read_only_reason: null,
}

beforeEach(cleanup)

describe('FileViewer', () => {
  it('renders the file in a CodeMirror view, read-only by default', () => {
    const { container } = render(<FileViewer file={file} />)
    expect(container.querySelector('.cm-editor')).not.toBeNull()
    expect(container.querySelector('[contenteditable="true"]')).toBeNull()
    expect(screen.getByText('dir with space/café.py')).toBeTruthy()
  })

  it('marks the requested line', () => {
    const { container } = render(<FileViewer file={file} line={2} />)
    expect(container.querySelectorAll('.cm-anchorLine')).toHaveLength(1)
  })

  it('omits the band when the line is out of range', () => {
    const { container } = render(<FileViewer file={file} line={9} />)
    expect(container.querySelector('.cm-anchorLine')).toBeNull()
  })

  it('shows binary and too-large states', () => {
    const { rerender } = render(<FileViewer file={{ ...file, binary: true }} />)
    expect(screen.getByText('Preview not available')).toBeTruthy()
    rerender(<FileViewer file={{ ...file, too_large: true, size: 2 * 1024 * 1024 }} />)
    expect(screen.getByText(/too large/i)).toBeTruthy()
  })

  it('keeps binary and too-large messages when editing is offered', () => {
    const { rerender } = render(<FileViewer file={{ ...file, binary: true }} editable />)
    expect(screen.getByText('Preview not available')).toBeTruthy()
    expect(screen.queryByText(/mixed line endings/)).toBeNull()
    rerender(
      <FileViewer
        file={{ ...file, too_large: true, size: 2 * 1024 * 1024 }}
        editable
      />,
    )
    expect(screen.getByText('File is too large to preview: 2.0 MB')).toBeTruthy()
  })

  it('has no Diff action by default', () => {
    render(<FileViewer file={file} />)
    expect(screen.queryByRole('button', { name: 'Diff' })).toBeNull()
  })

  it('shows a Diff action when a diff is available', () => {
    render(<FileViewer file={file} canShowDiff />)
    expect(screen.getByRole('button', { name: 'Diff' })).toBeTruthy()
  })

  it('calls onShowDiff when the Diff action is clicked', () => {
    const onShowDiff = vi.fn()
    render(<FileViewer file={file} canShowDiff onShowDiff={onShowDiff} />)
    fireEvent.click(screen.getByRole('button', { name: 'Diff' }))
    expect(onShowDiff).toHaveBeenCalledTimes(1)
  })

  it('shows loading, error, and empty states', () => {
    const { rerender } = render(<FileViewer file={null} loading />)
    expect(screen.getByText('Loading…')).toBeTruthy()
    rerender(<FileViewer file={null} error="nope" onRetry={() => {}} />)
    expect(screen.getByText('nope')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    rerender(<FileViewer file={null} />)
    expect(screen.getByText('Select a file')).toBeTruthy()
  })

  it('mounts the editor editable and forwards the props', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const onSave = vi.fn()
    const { container } = render(
      <FileViewer file={file} editable onChange={onChange} onSave={onSave} />,
    )
    const content = container.querySelector('.cm-content')
    expect(content?.getAttribute('contenteditable')).toBe('true')
    await user.click(content as HTMLElement)
    await user.keyboard('X')
    expect(onChange).toHaveBeenCalled()
    expect(onChange.mock.lastCall?.[0]).toContain('X')
    await user.keyboard('{Control>}s{/Control}')
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('reseeds the editor when reloadToken is forwarded', async () => {
    const user = userEvent.setup()
    const { container, rerender } = render(
      <FileViewer file={file} editable reloadToken={0} />,
    )
    await user.click(container.querySelector('.cm-content') as HTMLElement)
    await user.keyboard('X')
    rerender(
      <FileViewer file={{ ...file, content: 'y\n' }} editable reloadToken={0} />,
    )
    expect(container.querySelector('.cm-content')?.textContent).toContain('X')
    rerender(
      <FileViewer file={{ ...file, content: 'y\n' }} editable reloadToken={1} />,
    )
    expect(container.querySelector('.cm-content')?.textContent).toContain('y')
    expect(container.querySelector('.cm-content')?.textContent).not.toContain('X')
  })

  it('shows the read-only hint with its reason', () => {
    const locked = { ...file, writable: false, read_only_reason: 'symlink' }
    const { rerender } = render(<FileViewer file={locked} />)
    const hint = screen.getByText('read-only')
    expect(hint.getAttribute('title')).toBe('symlink')
    expect(hint.closest('header')).not.toBeNull()
    rerender(<FileViewer file={{ ...locked, read_only_reason: null }} />)
    expect(screen.getByText('read-only').getAttribute('title')).toBe('read only')
    rerender(<FileViewer file={{ ...locked, read_only_reason: '' }} />)
    expect(screen.getByText('read-only').getAttribute('title')).toBe('read only')
  })

  it('shows no read-only hint when the file is writable', () => {
    render(<FileViewer file={file} />)
    expect(screen.queryByText('read-only')).toBeNull()
  })

  it('shows no read-only hint while editing is wanted', () => {
    render(
      <FileViewer
        file={{ ...file, writable: false, read_only_reason: 'symlink' }}
        editable
      />,
    )
    expect(screen.queryByText('read-only')).toBeNull()
  })

  it('shows no read-only hint on a file that cannot be previewed', () => {
    render(
      <FileViewer
        file={{ ...file, binary: true, writable: false, read_only_reason: 'binary' }}
      />,
    )
    expect(screen.getByText('Preview not available')).toBeTruthy()
    expect(screen.queryByText('read-only')).toBeNull()
  })

  it('warns about mixed line endings before saving', () => {
    render(<FileViewer file={file} editable eol="mixed" />)
    expect(
      screen.getByText('mixed line endings — saving will use LF'),
    ).toBeTruthy()
  })

  it('names CRLF as the ending a mixed file saves with', () => {
    render(<FileViewer file={file} editable eol="mixed" dominantEol="crlf" />)
    expect(
      screen.getByText('mixed line endings — saving will use CRLF'),
    ).toBeTruthy()
  })

  it('names LF as the ending a mixed file saves with by default', () => {
    render(<FileViewer file={file} editable eol="mixed" dominantEol="lf" />)
    expect(
      screen.getByText('mixed line endings — saving will use LF'),
    ).toBeTruthy()
  })

  it('shows no notice for a file with one ending', () => {
    const { rerender } = render(<FileViewer file={file} editable eol="crlf" />)
    expect(screen.queryByText(/mixed line endings/)).toBeNull()
    rerender(<FileViewer file={file} editable />)
    expect(screen.queryByText(/mixed line endings/)).toBeNull()
  })

  it('renders no hint or notice without a file', () => {
    const { rerender } = render(<FileViewer file={null} loading eol="mixed" />)
    expect(screen.getByText('Loading…')).toBeTruthy()
    expect(screen.queryByText(/mixed line endings/)).toBeNull()
    rerender(<FileViewer file={null} error="nope" eol="mixed" />)
    expect(screen.getByText('nope')).toBeTruthy()
    rerender(<FileViewer file={null} eol="mixed" />)
    expect(screen.getByText('Select a file')).toBeTruthy()
    expect(screen.queryByText('read-only')).toBeNull()
    expect(screen.queryByText(/mixed line endings/)).toBeNull()
  })
})
