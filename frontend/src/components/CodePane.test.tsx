import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CodePane } from './CodePane'
import {
  gitDiff,
  gitStatus,
  listWorkspaceFiles,
  readWorkspaceFile,
} from '../api/opencode'

vi.mock('../api/opencode', () => ({
  listWorkspaceFiles: vi.fn(),
  readWorkspaceFile: vi.fn(),
  gitStatus: vi.fn(),
  gitDiff: vi.fn(),
}))

const listing = { workspace: '/ws', files: ['a.py', 'b.py'], truncated: false }
const fileA = {
  path: 'a.py',
  content: 'print(1)\n',
  size: 9,
  binary: false,
  too_large: false,
}
const git = {
  workspace: '/ws',
  repo: '/ws',
  is_repo: true,
  files: [{ path: 'a.py', status: 'M' as const }],
  truncated: false,
}
const gitPatch = {
  path: 'a.py',
  patch: '@@ -1 +1 @@\n-x\n+y\n',
  truncated: false,
  deleted: false,
  head: null,
  worktree: null,
  binary: false,
  sides_truncated: false,
}

const noop = () => {}

function renderPane(
  overrides: Partial<Parameters<typeof CodePane>[0]> = {},
) {
  return render(
    <CodePane
      threadId={1}
      treeCollapsed={false}
      onToggleTree={noop}
      onExpandTree={noop}
      paneMenu={null}
      openRequest={null}
      onOpenRequestHandled={noop}
      {...overrides}
    />,
  )
}

beforeEach(() => {
  cleanup()
  localStorage.clear()
  vi.resetAllMocks()
  vi.mocked(listWorkspaceFiles).mockResolvedValue(listing)
  vi.mocked(readWorkspaceFile).mockResolvedValue(fileA)
  vi.mocked(gitStatus).mockResolvedValue(git)
  vi.mocked(gitDiff).mockResolvedValue(gitPatch)
})

describe('CodePane', () => {
  it('loads the listing and opens a file', async () => {
    const user = userEvent.setup()
    render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    await screen.findByRole('button', { name: 'a.py' })
    await user.click(screen.getByRole('button', { name: 'a.py' }))
    await waitFor(() => expect(readWorkspaceFile).toHaveBeenCalledWith(1, 'a.py'))
    expect(await screen.findByRole('tab', { name: 'a.py' })).toBeTruthy()
    expect(document.querySelector('.cm-editor')).not.toBeNull()
  })

  it('opens an openRequest in a tab and reports it handled', async () => {
    const onOpenRequestHandled = vi.fn()
    render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={{ threadId: 1, path: 'b.py', line: 1, seq: 1 }}
        onOpenRequestHandled={onOpenRequestHandled}
      />,
    )
    await screen.findByRole('tab', { name: 'b.py' })
    await waitFor(() =>
      expect(onOpenRequestHandled).toHaveBeenCalledWith(1),
    )
    expect(onOpenRequestHandled).toHaveBeenCalledTimes(1)
    expect(readWorkspaceFile).toHaveBeenCalledWith(1, 'b.py')
  })

  it('ignores an openRequest made in another thread', async () => {
    const onOpenRequestHandled = vi.fn()
    render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={{ threadId: 2, path: 'b.py', line: 1, seq: 1 }}
        onOpenRequestHandled={onOpenRequestHandled}
      />,
    )
    await screen.findByRole('button', { name: 'a.py' })
    expect(screen.queryByRole('tab', { name: 'b.py' })).toBeNull()
    expect(readWorkspaceFile).not.toHaveBeenCalled()
    expect(onOpenRequestHandled).not.toHaveBeenCalled()
  })

  it('keeps a requested file that the listing does not include', async () => {
    vi.mocked(listWorkspaceFiles).mockResolvedValue({
      ...listing,
      files: ['a.py'],
    })
    vi.mocked(readWorkspaceFile).mockResolvedValue({
      ...fileA,
      path: 'new.py',
      content: 'print(2)\n',
    })
    render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={{ threadId: 1, path: 'new.py', seq: 1 }}
        onOpenRequestHandled={noop}
      />,
    )
    expect(await screen.findByRole('tab', { name: 'new.py' })).toBeTruthy()
    // Wait for the async listing reconcile, then prove it kept the tab.
    await screen.findByRole('button', { name: 'a.py' })
    await waitFor(() =>
      expect(readWorkspaceFile).toHaveBeenCalledWith(1, 'new.py'),
    )
    expect(screen.getByRole('tab', { name: 'new.py' })).toBeTruthy()
    expect(screen.queryByText('Select a file')).toBeNull()
    expect(document.querySelector('.cm-editor')).not.toBeNull()
  })

  it('keeps tabs when the listing is truncated', async () => {
    localStorage.setItem(
      'chatbot.codeTabs.1',
      JSON.stringify({ open: ['gone.py', 'a.py'], active: 'gone.py' }),
    )
    vi.mocked(listWorkspaceFiles).mockResolvedValue({
      ...listing,
      files: ['a.py'],
      truncated: true,
    })
    vi.mocked(readWorkspaceFile).mockResolvedValue({
      ...fileA,
      path: 'gone.py',
      content: 'print(3)\n',
    })
    render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    expect(await screen.findByText(/5,000/)).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'gone.py' })).toBeTruthy()
    await waitFor(() =>
      expect(readWorkspaceFile).toHaveBeenCalledWith(1, 'gone.py'),
    )
  })

  it('shows the truncated notice and refreshes', async () => {
    vi.mocked(listWorkspaceFiles).mockResolvedValue({
      ...listing,
      truncated: true,
    })
    const user = userEvent.setup()
    render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    expect(await screen.findByText(/5,000/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Refresh files' }))
    expect(listWorkspaceFiles).toHaveBeenCalledTimes(2)
  })

  it('drops a tab when the file disappears on refresh', async () => {
    const user = userEvent.setup()
    render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    vi.mocked(listWorkspaceFiles).mockResolvedValue({
      ...listing,
      files: ['b.py'],
    })
    await user.click(screen.getByRole('button', { name: 'Refresh files' }))
    await waitFor(() =>
      expect(screen.queryByRole('tab', { name: 'a.py' })).toBeNull(),
    )
    expect(screen.getByText('Select a file')).toBeTruthy()
  })

  it('expands the tree on Mod+P', async () => {
    const onExpandTree = vi.fn()
    render(
      <CodePane
        threadId={1}
        treeCollapsed={true}
        onToggleTree={noop}
        onExpandTree={onExpandTree}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    fireEvent.keyDown(window, { key: 'p', metaKey: true })
    expect(onExpandTree).toHaveBeenCalled()
  })

  it('focuses the filter on Mod+P when the tree is expanded', async () => {
    render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    fireEvent.keyDown(window, { key: 'p', metaKey: true })
    expect(document.activeElement).toBe(screen.getByLabelText('Filter files'))
  })

  it('focuses the filter on Mod+P from the changes tab', async () => {
    const user = userEvent.setup()
    renderPane()
    await user.click(screen.getByRole('button', { name: 'Changes' }))
    expect(screen.queryByLabelText('Filter files')).toBeNull()

    fireEvent.keyDown(window, { key: 'p', metaKey: true })

    const input = await screen.findByLabelText('Filter files')
    expect(document.activeElement).toBe(input)
  })

  it('shows a flat result list while filtering', async () => {
    const user = userEvent.setup()
    render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    await screen.findByRole('button', { name: 'a.py' })
    await user.type(screen.getByLabelText('Filter files'), 'b')
    expect(screen.queryByRole('button', { name: 'a.py' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'b.py' }))
    expect(await screen.findByRole('tab', { name: 'b.py' })).toBeTruthy()
  })

  it('moves the quick-open selection with arrows and opens it with Enter', async () => {
    const user = userEvent.setup()
    render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    await screen.findByRole('button', { name: 'a.py' })
    const input = screen.getByLabelText('Filter files')
    await user.type(input, 'py')
    await user.keyboard('{ArrowDown}{Enter}')
    await waitFor(() =>
      expect(readWorkspaceFile).toHaveBeenCalledWith(1, 'b.py'),
    )
    expect(await screen.findByRole('tab', { name: 'b.py' })).toBeTruthy()
    expect(document.activeElement).toBe(input)
  })

  it('opens the first quick-open result on Enter', async () => {
    const user = userEvent.setup()
    render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    await screen.findByRole('button', { name: 'a.py' })
    await user.type(screen.getByLabelText('Filter files'), 'py')
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(readWorkspaceFile).toHaveBeenCalledWith(1, 'a.py'),
    )
    expect(await screen.findByRole('tab', { name: 'a.py' })).toBeTruthy()
  })

  it('keeps tree expansion when the tree column is collapsed', async () => {
    vi.mocked(listWorkspaceFiles).mockResolvedValue({
      ...listing,
      files: ['src/deep/a.py'],
    })
    const user = userEvent.setup()
    const view = render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    await user.click(
      await screen.findByRole('button', { name: 'Expand deep' }),
    )
    expect(screen.getByRole('button', { name: 'a.py' })).toBeTruthy()

    view.rerender(
      <CodePane
        threadId={1}
        treeCollapsed={true}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    view.rerender(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    expect(screen.getByRole('button', { name: 'a.py' })).toBeTruthy()
  })

  it('shows a listing error and recovers on refresh', async () => {
    vi.mocked(listWorkspaceFiles).mockRejectedValueOnce(
      new Error('listing failed'),
    )
    const user = userEvent.setup()
    render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    expect(await screen.findByText(/listing failed/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Refresh files' }))
    expect(await screen.findByRole('button', { name: 'a.py' })).toBeTruthy()
  })

  it('shows a read error and retries', async () => {
    vi.mocked(readWorkspaceFile).mockRejectedValueOnce(
      new Error('path escapes the workspace'),
    )
    const user = userEvent.setup()
    render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    expect(await screen.findByText('path escapes the workspace')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(document.querySelector('.cm-editor')).not.toBeNull())
  })

  it('restores persisted tabs and persists changes', async () => {
    localStorage.setItem(
      'chatbot.codeTabs.1',
      JSON.stringify({ open: ['a.py'], active: 'a.py' }),
    )
    const user = userEvent.setup()
    render(
      <CodePane
        threadId={1}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    expect(await screen.findByRole('tab', { name: 'a.py' })).toBeTruthy()
    expect(readWorkspaceFile).toHaveBeenCalledWith(1, 'a.py')

    await user.click(screen.getByRole('button', { name: 'Close a.py' }))
    expect(screen.queryByRole('tab', { name: 'a.py' })).toBeNull()
    expect(screen.getByText('Select a file')).toBeTruthy()
    expect(
      JSON.parse(localStorage.getItem('chatbot.codeTabs.1') ?? 'null'),
    ).toEqual({ open: [], active: null })
  })

  it('git button opens the changes list', async () => {
    const onExpandTree = vi.fn()
    const user = userEvent.setup()
    renderPane({ onExpandTree })
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    const row = await screen.findByRole('button', { name: /a\.py/ })
    expect(row.getAttribute('aria-current')).toBeNull()
    expect(onExpandTree).toHaveBeenCalled()
  })

  it('changes row opens a diff tab', async () => {
    const user = userEvent.setup()
    renderPane()
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    await user.click(await screen.findByRole('button', { name: /a\.py/ }))
    await waitFor(() => expect(gitDiff).toHaveBeenCalledWith(1, 'a.py'))
    await waitFor(() =>
      expect(
        document.querySelector('.cm-insertedLine')?.textContent,
      ).toContain('y'),
    )
    expect(document.querySelector('.cm-deletedLine')?.textContent).toContain('x')
    expect(screen.getByRole('tab', { name: 'a.py' })).toBeTruthy()
  })

  it('file toggle shows the plain file', async () => {
    const user = userEvent.setup()
    renderPane()
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    await user.click(await screen.findByRole('button', { name: /a\.py/ }))
    await waitFor(() =>
      expect(
        document.querySelector('.cm-insertedLine')?.textContent,
      ).toContain('y'),
    )
    await user.click(screen.getByRole('button', { name: 'File' }))
    await waitFor(() =>
      expect(readWorkspaceFile).toHaveBeenCalledWith(1, 'a.py'),
    )
    await waitFor(() =>
      expect(document.querySelector('.cm-content')?.textContent).toContain(
        'print(1)',
      ),
    )
    expect(document.querySelector('.cm-insertedLine')).toBeNull()
  })

  it('diff toggle returns from the file to the patch', async () => {
    const user = userEvent.setup()
    renderPane()
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    await user.click(await screen.findByRole('button', { name: /a\.py/ }))
    await waitFor(() =>
      expect(
        document.querySelector('.cm-insertedLine')?.textContent,
      ).toContain('y'),
    )

    await user.click(screen.getByRole('button', { name: 'File' }))
    await waitFor(() =>
      expect(document.querySelector('.cm-content')?.textContent).toContain(
        'print(1)',
      ),
    )
    expect(screen.queryByRole('button', { name: 'File' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Diff' }))
    await waitFor(() =>
      expect(
        document.querySelector('.cm-deletedLine')?.textContent,
      ).toContain('x'),
    )
  })

  it('refresh keeps a deleted diff tab', async () => {
    vi.mocked(gitStatus).mockResolvedValue({
      ...git,
      files: [{ path: 'a.py', status: 'D' }],
    })
    vi.mocked(gitDiff).mockResolvedValue({
      path: 'a.py',
      patch: 'deleted file mode 100644\n@@ -1 +0,0 @@\n-print(1)\n',
      truncated: false,
      deleted: true,
      head: 'print(1)\n',
      worktree: null,
      binary: false,
      sides_truncated: false,
    })
    const user = userEvent.setup()
    renderPane()
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    await user.click(await screen.findByRole('button', { name: /a\.py/ }))
    await screen.findByText('-print(1)')
    vi.mocked(listWorkspaceFiles).mockResolvedValue({
      ...listing,
      files: ['b.py'],
    })
    await user.click(screen.getByRole('button', { name: 'Refresh files' }))
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'a.py' })).toBeTruthy(),
    )
    expect(await screen.findByText('-print(1)')).toBeTruthy()
  })

  it('hides the git button outside a repo', async () => {
    vi.mocked(gitStatus).mockResolvedValue({
      ...git,
      repo: null,
      is_repo: false,
      files: [],
    })
    renderPane()
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Git changes' })).toBeNull(),
    )
  })

  it('shows a git error in the changes list', async () => {
    vi.mocked(gitStatus).mockRejectedValue(new Error('git is not installed'))
    const user = userEvent.setup()
    renderPane()
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    const errorLine = await screen.findByRole('alert')
    expect(errorLine.textContent).toContain('git is not installed')
  })
})
