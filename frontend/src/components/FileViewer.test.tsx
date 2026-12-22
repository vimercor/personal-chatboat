import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { FileViewer } from './FileViewer'

const file = {
  path: 'dir with space/café.py',
  content: 'print(1)\nprint(2)\n',
  size: 18,
  binary: false,
  too_large: false,
}

beforeEach(cleanup)

describe('FileViewer', () => {
  it('renders the file in a CodeMirror view', () => {
    const { container } = render(<FileViewer file={file} />)
    expect(container.querySelector('.cm-editor')).not.toBeNull()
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
})
