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
  it('renders line numbers and highlighted code', () => {
    render(<FileViewer file={file} />)
    expect(screen.getAllByTestId('line-number')).toHaveLength(2)
    expect(document.querySelector('.hljs')).not.toBeNull()
    expect(screen.getByText('dir with space/café.py')).toBeTruthy()
  })

  it('marks the requested line', () => {
    render(<FileViewer file={file} line={2} />)
    expect(screen.getByTestId('line-highlight').getAttribute('data-line')).toBe('2')
  })

  it('omits the band when the line is out of range', () => {
    render(<FileViewer file={file} line={9} />)
    expect(screen.queryByTestId('line-highlight')).toBeNull()
  })

  it('scrolls the marked line to the centre', () => {
    render(<FileViewer file={file} line={2} />)
    const scroller = screen.getByTestId('file-viewer-scroll')
    const lineHeight = Number.parseFloat(getComputedStyle(scroller).lineHeight)
    expect(scroller.scrollTop).toBe(lineHeight + lineHeight / 2)
  })

  it('clamps the scroll target at the top', () => {
    const { rerender } = render(<FileViewer file={file} line={2} />)
    const scroller = screen.getByTestId('file-viewer-scroll')
    Object.defineProperty(scroller, 'clientHeight', {
      configurable: true,
      value: 400,
    })
    scroller.scrollTop = 500
    rerender(<FileViewer file={file} line={1} />)
    expect(scroller.scrollTop).toBe(0)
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
