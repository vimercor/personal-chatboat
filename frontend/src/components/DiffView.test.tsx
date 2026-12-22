import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DiffView } from './DiffView'

const patch =
  'diff --git a/a.txt b/a.txt\nindex 1..2 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n'

beforeEach(cleanup)

describe('DiffView', () => {
  it('names the region and shows the path in the header', () => {
    render(<DiffView path="dir/a.txt" patch={patch} />)
    expect(
      screen.getByRole('region', { name: 'Diff of dir/a.txt' }),
    ).toBeTruthy()
    expect(screen.getByText('dir/a.txt')).toBeTruthy()
  })

  it('renders changed chunks in a CM6 merge view', () => {
    const { container } = render(<DiffView path="a.txt" patch={patch} />)
    expect(container.querySelector('.cm-editor')).not.toBeNull()
    expect(
      container.querySelector('.cm-insertedLine')?.textContent,
    ).toContain('two')
    expect(container.querySelector('.cm-deletedLine')?.textContent).toContain(
      'one',
    )
  })

  it('keeps the row renderer when the patch is truncated', () => {
    const { container } = render(
      <DiffView path="a.txt" patch={patch} truncated />,
    )
    expect(container.querySelector('.cm-editor')).toBeNull()
    expect(container.querySelector('[data-kind="add"]')).not.toBeNull()
  })

  it('keeps the row renderer for a patch that cannot be reconstructed', () => {
    const { container } = render(
      <DiffView path="a.txt" patch={'@@ -1,3 +1,3 @@\n one\n'} />,
    )
    expect(container.querySelector('.cm-editor')).toBeNull()
    expect(container.querySelector('[data-kind="hunk"]')).not.toBeNull()
  })

  it('reports a patch with no textual changes', () => {
    render(
      <DiffView
        path="a.txt"
        patch={
          'diff --git a/a.txt b/a.txt\ndeleted file mode 100644\nindex 1..0 100644\n'
        }
      />,
    )
    expect(screen.getByText('No textual changes')).toBeTruthy()
  })

  it('renders a binary patch line as text', () => {
    render(
      <DiffView
        path="x.png"
        patch={
          'diff --git a/x.png b/x.png\nindex 1..2 100644\nBinary files a/x.png and b/x.png differ\n'
        }
      />,
    )
    expect(
      screen.getByText('Binary files a/x.png and b/x.png differ'),
    ).toBeTruthy()
  })

  it('shows the truncation notice', () => {
    render(<DiffView path="a.txt" patch={patch} truncated />)
    expect(screen.getByText('Patch truncated at 512 KiB')).toBeTruthy()
  })

  it('toggles the File button and calls onShowFile', async () => {
    const onShowFile = vi.fn()
    const user = userEvent.setup()
    const { rerender } = render(
      <DiffView path="a.txt" patch={patch} onShowFile={onShowFile} />,
    )
    await user.click(screen.getByRole('button', { name: 'File' }))
    expect(onShowFile).toHaveBeenCalledTimes(1)
    rerender(<DiffView path="a.txt" patch={patch} canShowFile={false} />)
    expect(screen.queryByRole('button', { name: 'File' })).toBeNull()
  })

  it('shows an error with a Retry button', async () => {
    const onRetry = vi.fn()
    const user = userEvent.setup()
    render(<DiffView path="a.txt" patch={null} error="nope" onRetry={onRetry} />)
    expect(screen.getByText('nope')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('shows a loading state and marks a deleted file', () => {
    const { rerender } = render(<DiffView path="a.txt" patch={null} loading />)
    expect(screen.getByText('Loading…')).toBeTruthy()
    rerender(<DiffView path="a.txt" patch={patch} deleted />)
    expect(screen.getByText('deleted')).toBeTruthy()
  })
})
