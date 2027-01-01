import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  act,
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
  writeWorkspaceFile,
  WorkspaceConflictError,
  type ConflictState,
} from '../api/opencode'
import { clearBuffers } from '../lib/editBuffers'
import { ApiError } from '../api/client'

vi.mock('../api/opencode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/opencode')>()
  return {
    ...actual,
    listWorkspaceFiles: vi.fn(),
    readWorkspaceFile: vi.fn(),
    gitStatus: vi.fn(),
    gitDiff: vi.fn(),
    writeWorkspaceFile: vi.fn(),
  }
})

const listing = { workspace: '/ws', files: ['a.py', 'b.py'], truncated: false }
const fileA = {
  path: 'a.py',
  content: 'print(1)\n',
  size: 9,
  binary: false,
  too_large: false,
  revision: 'r1',
  writable: true,
  read_only_reason: null,
}
const fileB = {
  path: 'b.py',
  content: 'b\n',
  size: 2,
  binary: false,
  too_large: false,
  revision: 'rb',
  writable: true,
  read_only_reason: null,
}

/** The disk state behind a 409, shaped as the API reports it. */
function conflictError(overrides: Partial<Omit<ConflictState, 'path'>> = {}) {
  return new WorkspaceConflictError({
    revision: 'r2',
    content: 'other\n',
    size: 6,
    binary: false,
    too_large: false,
    deleted: false,
    ...overrides,
  })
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
  head: 'x\n',
  worktree: 'y\n',
  binary: false,
  sides_truncated: false,
}

const noop = () => {}

/** A promise a test settles by hand, to interleave two in-flight requests. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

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
  // Clears the tab-persistence mock's store, not the edit buffers: buffers are
  // memory-only and `clearBuffers()` below is what resets them.
  localStorage.clear()
  clearBuffers()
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
      expect(document.querySelector('.cm-content')?.textContent).toContain('y'),
    )
    expect(screen.getByRole('tab', { name: 'a.py' })).toBeTruthy()
  })

  it('file toggle shows the plain file', async () => {
    const user = userEvent.setup()
    renderPane()
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    await user.click(await screen.findByRole('button', { name: /a\.py/ }))
    await waitFor(() =>
      expect(document.querySelector('.cm-content')?.textContent).toContain('y'),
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
    expect(screen.queryByRole('button', { name: 'Diff' })).toBeTruthy()
  })

  it('diff toggle returns from the file to the patch', async () => {
    const user = userEvent.setup()
    renderPane()
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    await user.click(await screen.findByRole('button', { name: /a\.py/ }))
    await waitFor(() =>
      expect(document.querySelector('.cm-content')?.textContent).toContain('y'),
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
      expect(document.querySelector('.cm-content')?.textContent).toContain('y'),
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

  it('requests fresh git status for manual refreshes only', async () => {
    const user = userEvent.setup()
    renderPane()
    await waitFor(() => expect(gitStatus).toHaveBeenCalledTimes(1))
    expect(gitStatus).toHaveBeenLastCalledWith(1)

    await user.click(screen.getByRole('button', { name: 'Refresh files' }))
    await waitFor(() =>
      expect(gitStatus).toHaveBeenLastCalledWith(1, { refresh: true }),
    )

    const beforeChanges = vi.mocked(gitStatus).mock.calls.length
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    await waitFor(() =>
      expect(vi.mocked(gitStatus).mock.calls.length).toBeGreaterThan(
        beforeChanges,
      ),
    )
    expect(gitStatus).toHaveBeenLastCalledWith(1, { refresh: true })

    const beforeSidebar = vi.mocked(gitStatus).mock.calls.length
    await user.click(screen.getByRole('button', { name: 'Changes' }))
    await waitFor(() =>
      expect(vi.mocked(gitStatus).mock.calls.length).toBeGreaterThan(
        beforeSidebar,
      ),
    )
    expect(gitStatus).toHaveBeenLastCalledWith(1, { refresh: true })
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

  it('passes the repo and branch from git status to the changes header', async () => {
    vi.mocked(gitStatus).mockResolvedValue({
      ...git,
      repo: '/worktrees/b65d1d/feature-x',
      branch: 'feat/elements-phase-c',
    })
    const user = userEvent.setup()
    renderPane()
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    expect(await screen.findByText('feature-x')).toBeTruthy()
    expect(screen.getByText('feature-x').getAttribute('title')).toBe(
      '/worktrees/b65d1d/feature-x',
    )
    expect(screen.getByText('⎇ feat/elements-phase-c')).toBeTruthy()
  })

  it('shows the repo header on a clean working tree', async () => {
    vi.mocked(gitStatus).mockResolvedValue({
      ...git,
      repo: '/repo/feature-x',
      branch: 'main',
      files: [],
    })
    const user = userEvent.setup()
    renderPane()
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    expect(await screen.findByText('Working tree clean')).toBeTruthy()
    expect(screen.getByText('feature-x')).toBeTruthy()
    expect(screen.getByText('⎇ main')).toBeTruthy()
  })

  it('shows a git error in the changes list', async () => {
    vi.mocked(gitStatus).mockRejectedValue(new Error('git is not installed'))
    const user = userEvent.setup()
    renderPane()
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    const errorLine = await screen.findByRole('alert')
    expect(errorLine.textContent).toContain('git is not installed')
  })

  it('lists current-run tool files alongside git files in Changes', async () => {
    vi.mocked(readWorkspaceFile).mockImplementation(async (_threadId, path) => ({
      ...fileA,
      path,
      content: path === 'new.ts' ? 'new content\n' : 'tool content\n',
    }))
    const user = userEvent.setup()
    const toolCalls = [
      {
        id: '1',
        name: 'edit',
        input: { path: '/ws/tool.ts' },
        status: 'success' as const,
      },
      {
        id: '2',
        name: 'write',
        input: { path: 'new.ts' },
        status: 'success' as const,
      },
    ]
    renderPane({ toolCalls })
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    expect(await screen.findByRole('button', { name: /a\.py/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /tool\.ts/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /new\.ts/ })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: /new\.ts/ }))
    await waitFor(() =>
      expect(readWorkspaceFile).toHaveBeenCalledWith(1, 'new.ts'),
    )
    await waitFor(() =>
      expect(document.querySelector('.cm-content')?.textContent).toContain(
        'new content',
      ),
    )
    expect(gitDiff).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /a\.py/ }))
    await waitFor(() => expect(gitDiff).toHaveBeenCalledWith(1, 'a.py'))
  })

  it('updates tool files when the toolCalls prop changes', async () => {
    const user = userEvent.setup()
    const props = {
      threadId: 1,
      treeCollapsed: false,
      onToggleTree: noop,
      onExpandTree: noop,
      paneMenu: null,
      openRequest: null,
      onOpenRequestHandled: noop,
    }
    const { rerender } = render(
      <CodePane
        {...props}
        toolCalls={[
          {
            id: '1',
            name: 'edit',
            input: { path: '/ws/one.ts' },
            status: 'success',
          },
        ]}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    expect(await screen.findByRole('button', { name: /one\.ts/ })).toBeTruthy()

    rerender(
      <CodePane
        {...props}
        toolCalls={[
          {
            id: '2',
            name: 'write',
            input: { path: '/ws/two.ts' },
            status: 'success',
          },
        ]}
      />,
    )
    expect(await screen.findByRole('button', { name: /two\.ts/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /one\.ts/ })).toBeNull()
  })

  it('drops stale tool files when the thread workspace changes', async () => {
    vi.mocked(gitStatus).mockImplementation(async (threadId) =>
      threadId === 1
        ? git
        : { ...git, workspace: '/ws2', files: [] },
    )
    const user = userEvent.setup()
    const props = {
      treeCollapsed: false,
      onToggleTree: noop,
      onExpandTree: noop,
      paneMenu: null,
      openRequest: null,
      onOpenRequestHandled: noop,
      toolCalls: [
        {
          id: '1',
          name: 'edit',
          input: { path: '/ws/one.ts' },
          status: 'success' as const,
        },
      ],
    }
    const { rerender } = render(<CodePane threadId={1} {...props} />)
    await user.click(screen.getByRole('button', { name: 'Git changes' }))
    expect(await screen.findByRole('button', { name: /one\.ts/ })).toBeTruthy()

    rerender(<CodePane threadId={2} {...props} />)
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /one\.ts/ })).toBeNull(),
    )
    expect(screen.getByText('Working tree clean')).toBeTruthy()
  })

  it('keeps typed text when switching tabs and back', async () => {
    // b.py is read-only: the editor must toggle back to editable for a.py and
    // still show the typed text, not the refetched server text.
    vi.mocked(readWorkspaceFile).mockImplementation(async (_threadId, path) =>
      path === 'b.py'
        ? {
            ...fileA,
            path: 'b.py',
            content: 'b\n',
            revision: 'rb',
            writable: false,
            read_only_reason: 'symlink',
          }
        : fileA,
    )
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}a{/Control}X')
    expect(content()?.textContent).toContain('X')

    await user.click(screen.getByRole('button', { name: 'b.py' }))
    await screen.findByRole('tab', { name: 'b.py' })
    await waitFor(() =>
      expect(container.querySelector('[contenteditable="true"]')).toBeNull(),
    )
    await user.click(screen.getByRole('tab', { name: 'a.py' }))

    await waitFor(() => expect(readWorkspaceFile).toHaveBeenCalledTimes(3))
    expect(content()?.textContent).toContain('X')
  })

  it('reseeds a clean file when a refresh reports a new revision', async () => {
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await waitFor(() =>
      expect(container.querySelector('.cm-content')?.textContent).toContain(
        'print(1)',
      ),
    )
    vi.mocked(readWorkspaceFile).mockResolvedValue({
      ...fileA,
      content: 'print(2)\n',
      revision: 'r2',
    })
    await user.click(screen.getByRole('button', { name: 'Refresh files' }))
    await waitFor(() =>
      expect(container.querySelector('.cm-content')?.textContent).toContain(
        'print(2)',
      ),
    )
  })

  it('saves on Mod-s with the loaded revision', async () => {
    vi.mocked(writeWorkspaceFile).mockResolvedValue({
      ...fileA,
      content: 'x\n',
      revision: 'r2',
    })
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}a{/Control}x')
    expect(screen.getByRole('tab', { name: 'a.py' }).textContent).toContain('●')

    await user.keyboard('{Control>}s{/Control}')

    await waitFor(() =>
      expect(writeWorkspaceFile).toHaveBeenCalledWith(1, 'a.py', 'x\n', 'r1'),
    )
    await waitFor(() =>
      expect(
        screen.getByRole('tab', { name: 'a.py' }).textContent,
      ).not.toContain('●'),
    )
  })

  it('saves a CRLF file back with CRLF', async () => {
    vi.mocked(readWorkspaceFile).mockResolvedValue({
      ...fileA,
      content: 'x\r\n',
      size: 3,
    })
    vi.mocked(writeWorkspaceFile).mockResolvedValue({
      ...fileA,
      content: 'y\r\n',
      size: 3,
      revision: 'r2',
    })
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    await waitFor(() =>
      expect(container.querySelector('.cm-content')).not.toBeNull(),
    )
    await user.click(container.querySelector('.cm-content') as HTMLElement)
    await user.keyboard('{Control>}a{/Control}y{Control>}s{/Control}')
    await waitFor(() =>
      expect(writeWorkspaceFile).toHaveBeenCalledWith(1, 'a.py', 'y\r\n', 'r1'),
    )
  })

  it('tells the header when the file has mixed endings', async () => {
    vi.mocked(readWorkspaceFile).mockResolvedValue({
      ...fileA,
      content: 'a\r\nb\n',
      size: 6,
    })
    const user = userEvent.setup()
    renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    expect(
      await screen.findByText('mixed line endings — saving will use LF'),
    ).toBeTruthy()
  })

  it('keeps the typed text when a refresh reports another revision', async () => {
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('X')

    vi.mocked(readWorkspaceFile).mockResolvedValue({
      ...fileA,
      content: 'other\n',
      revision: 'r2',
    })
    await user.click(screen.getByRole('button', { name: 'Refresh files' }))
    await waitFor(() => expect(readWorkspaceFile).toHaveBeenCalledTimes(2))

    expect(content()?.textContent).toContain('X')
    expect(content()?.textContent).not.toContain('other')
    expect(writeWorkspaceFile).not.toHaveBeenCalled()
  })

  it('does not save a read-only file on Mod-s', async () => {
    vi.mocked(readWorkspaceFile).mockResolvedValue({
      ...fileA,
      writable: false,
      read_only_reason: 'symlink',
    })
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    await waitFor(() =>
      expect(container.querySelector('.cm-content')).not.toBeNull(),
    )
    expect(container.querySelector('[contenteditable="true"]')).toBeNull()
    await user.click(container.querySelector('.cm-content') as HTMLElement)
    await user.keyboard('{Control>}s{/Control}')
    expect(writeWorkspaceFile).not.toHaveBeenCalled()
  })

  it('keeps a deleted file editable while its text is unsaved', async () => {
    vi.mocked(writeWorkspaceFile).mockResolvedValue({
      ...fileA,
      content: 'print(1)X\n',
      revision: 'r2',
    })
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('X')
    expect(screen.getByRole('tab', { name: 'a.py' }).textContent).toContain('●')

    // The file is deleted on disk while the typed text is still unsaved.
    vi.mocked(readWorkspaceFile).mockRejectedValue(
      new ApiError(404, 'file not found'),
    )
    await user.click(screen.getByRole('button', { name: 'Refresh files' }))
    await waitFor(() => expect(readWorkspaceFile).toHaveBeenCalledTimes(2))

    expect(container.querySelector('.cm-editor')).not.toBeNull()
    expect(content()?.textContent).toContain('X')
    expect(screen.queryByText(/file not found/)).toBeNull()
    expect(screen.getByRole('tab', { name: 'a.py' }).textContent).toContain('●')

    // Saving recreates the file: the buffer's base is "absent" now.
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}s{/Control}')
    await waitFor(() => expect(writeWorkspaceFile).toHaveBeenCalledTimes(1))
    const [threadId, path, payload, revision] = vi.mocked(writeWorkspaceFile).mock
      .calls[0]
    expect([threadId, path, revision]).toEqual([1, 'a.py', null])
    expect(payload).toContain('X')
  })

  it('ignores a fetch that started before a save', async () => {
    const save = deferred<typeof fileA>()
    const read = deferred<typeof fileA>()
    vi.mocked(writeWorkspaceFile).mockReturnValueOnce(save.promise)
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}a{/Control}x')

    // The save is on the wire and a refresh starts a GET behind it.
    await user.keyboard('{Control>}s{/Control}')
    await waitFor(() =>
      expect(writeWorkspaceFile).toHaveBeenCalledWith(1, 'a.py', 'x\n', 'r1'),
    )
    vi.mocked(readWorkspaceFile).mockReturnValueOnce(read.promise)
    await user.click(screen.getByRole('button', { name: 'Refresh files' }))
    await waitFor(() => expect(readWorkspaceFile).toHaveBeenCalledTimes(2))

    // The save lands first, then the GET reports the text from before it.
    await act(async () => {
      save.resolve({ ...fileA, content: 'x\n', revision: 'r2' })
    })
    await act(async () => {
      read.resolve(fileA)
    })

    expect(content()?.textContent).toBe('x')
    expect(
      screen.getByRole('tab', { name: 'a.py' }).textContent,
    ).not.toContain('●')

    // The next save builds on the saved revision, not the stale fetch's.
    vi.mocked(writeWorkspaceFile).mockResolvedValue({
      ...fileA,
      content: 'x\n',
      revision: 'r3',
    })
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}s{/Control}')
    await waitFor(() =>
      expect(writeWorkspaceFile).toHaveBeenCalledWith(1, 'a.py', 'x\n', 'r2'),
    )
  })

  it('shows a missing file when the buffer is clean', async () => {
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await waitFor(() =>
      expect(container.querySelector('.cm-content')?.textContent).toContain(
        'print(1)',
      ),
    )

    vi.mocked(readWorkspaceFile).mockRejectedValue(
      new ApiError(404, 'file not found'),
    )
    await user.click(screen.getByRole('button', { name: 'Refresh files' }))

    // Nothing to keep, so the vanished file is reported as before.
    expect(await screen.findByText(/file not found/)).toBeTruthy()
    expect(container.querySelector('.cm-editor')).toBeNull()
  })

  it('shows a read error other than 404 even with unsaved text', async () => {
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('X')

    vi.mocked(readWorkspaceFile).mockRejectedValue(
      new ApiError(500, 'disk is on fire'),
    )
    await user.click(screen.getByRole('button', { name: 'Refresh files' }))

    // Only a 404 means "deleted"; any other failure is an error to show.
    expect(await screen.findByText(/disk is on fire/)).toBeTruthy()
    expect(container.querySelector('.cm-editor')).toBeNull()
  })

  it('shows the banner when a save conflicts and keeps the typed text', async () => {
    vi.mocked(writeWorkspaceFile).mockRejectedValueOnce(conflictError())
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}a{/Control}x{Control>}s{/Control}')

    const banner = await screen.findByRole('status')
    expect(banner.textContent).toContain('a.py')
    expect(banner.textContent).toContain('changed on disk')
    // The typed text is never replaced by the disk's version on a conflict.
    expect(content()?.textContent).toBe('x')
    expect(screen.getByRole('tab', { name: 'a.py' }).textContent).toContain(
      '●',
    )
  })

  it('keep mine re-sends the typed text with the conflict revision', async () => {
    vi.mocked(writeWorkspaceFile)
      .mockRejectedValueOnce(conflictError())
      .mockResolvedValueOnce({ ...fileA, content: 'x\n', revision: 'r3' })
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}a{/Control}x{Control>}s{/Control}')
    await screen.findByRole('status')

    await user.click(screen.getByRole('button', { name: 'Keep mine' }))

    await waitFor(() => expect(writeWorkspaceFile).toHaveBeenCalledTimes(2))
    // Re-sent against the disk's revision, with the text the user typed.
    expect(vi.mocked(writeWorkspaceFile).mock.calls[1]).toEqual([
      1,
      'a.py',
      'x\n',
      'r2',
    ])
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(content()?.textContent).toBe('x')
    expect(
      screen.getByRole('tab', { name: 'a.py' }).textContent,
    ).not.toContain('●')
  })

  it('reload their version replaces the buffer with the disk text', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    // Restored in a finally so a failed assertion cannot leak the mock into
    // every later test in this file.
    try {
      vi.mocked(writeWorkspaceFile).mockRejectedValueOnce(conflictError())
      const user = userEvent.setup()
      const { container } = renderPane()
      await user.click(await screen.findByRole('button', { name: 'a.py' }))
      await screen.findByRole('tab', { name: 'a.py' })
      const content = () => container.querySelector('.cm-content')
      await waitFor(() => expect(content()).not.toBeNull())
      await user.click(content() as HTMLElement)
      await user.keyboard('{Control>}a{/Control}x{Control>}s{/Control}')
      await screen.findByRole('status')

      await user.click(
        screen.getByRole('button', { name: 'Reload their version' }),
      )

      expect(confirm).toHaveBeenCalledWith('Discard your unsaved changes?')
      await waitFor(() => expect(content()?.textContent).toBe('other'))
      expect(screen.queryByRole('status')).toBeNull()
      // Nothing was written: reloading only adopts the disk's text.
      expect(writeWorkspaceFile).toHaveBeenCalledTimes(1)
      expect(
        screen.getByRole('tab', { name: 'a.py' }).textContent,
      ).not.toContain('●')
    } finally {
      confirm.mockRestore()
    }
  })

  it('does not reload their version when the confirm is declined', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    try {
      vi.mocked(writeWorkspaceFile).mockRejectedValueOnce(conflictError())
      const user = userEvent.setup()
      const { container } = renderPane()
      await user.click(await screen.findByRole('button', { name: 'a.py' }))
      await screen.findByRole('tab', { name: 'a.py' })
      const content = () => container.querySelector('.cm-content')
      await waitFor(() => expect(content()).not.toBeNull())
      await user.click(content() as HTMLElement)
      await user.keyboard('{Control>}a{/Control}x{Control>}s{/Control}')
      await screen.findByRole('status')

      await user.click(
        screen.getByRole('button', { name: 'Reload their version' }),
      )

      expect(confirm).toHaveBeenCalledTimes(1)
      expect(content()?.textContent).toBe('x')
      expect(screen.getByRole('status')).toBeTruthy()
    } finally {
      confirm.mockRestore()
    }
  })

  it('a save for one file does not clear a conflict held for another', async () => {
    const laterB = deferred<typeof fileB>()
    let bReads = 0
    vi.mocked(readWorkspaceFile).mockImplementation(async (_threadId, path) => {
      if (path === 'a.py') return fileA
      bReads++
      return bReads === 1 ? fileB : laterB.promise
    })
    vi.mocked(writeWorkspaceFile)
      .mockRejectedValueOnce(conflictError())
      .mockResolvedValueOnce({ ...fileA, content: 'y\n', revision: 'r2' })
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'b.py' }))
    await screen.findByRole('tab', { name: 'b.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()?.textContent).toContain('b'))
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}a{/Control}x{Control>}s{/Control}')
    await waitFor(() =>
      expect(writeWorkspaceFile).toHaveBeenCalledWith(1, 'b.py', 'x\n', 'rb'),
    )
    expect((await screen.findByRole('status')).textContent).toContain('b.py')

    // Another file saves successfully: its own held state only.
    await user.click(screen.getByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    await waitFor(() => expect(content()?.textContent).toContain('print(1)'))
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}a{/Control}y{Control>}s{/Control}')
    await waitFor(() =>
      expect(writeWorkspaceFile).toHaveBeenCalledWith(1, 'a.py', 'y\n', 'r1'),
    )
    expect(screen.queryByRole('status')).toBeNull()

    // Back on b.py the conflict is still held, but its banner waits for that
    // file: no conflict is actionable before the file is loaded again.
    await user.click(screen.getByRole('tab', { name: 'b.py' }))
    expect(screen.queryByRole('status')).toBeNull()

    await act(async () => {
      laterB.resolve({ ...fileB, content: 'other\n', revision: 'r2' })
    })
    const banner = await screen.findByRole('status')
    expect(banner.textContent).toContain('b.py')
    expect(content()?.textContent).toBe('x')
  })

  it('does not show a conflict that arrives for a file no longer active', async () => {
    const laterA = deferred<typeof fileA>()
    let aReads = 0
    vi.mocked(readWorkspaceFile).mockImplementation(async (_threadId, path) => {
      if (path === 'b.py') return fileB
      aReads++
      return aReads === 1 ? fileA : laterA.promise
    })
    const save = deferred<typeof fileA>()
    vi.mocked(writeWorkspaceFile).mockReturnValueOnce(save.promise)
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}a{/Control}x{Control>}s{/Control}')
    await waitFor(() =>
      expect(writeWorkspaceFile).toHaveBeenCalledWith(1, 'a.py', 'x\n', 'r1'),
    )

    // Leave a.py while its save is still on the wire, then reject it.
    await user.click(screen.getByRole('button', { name: 'b.py' }))
    await screen.findByRole('tab', { name: 'b.py' })
    await waitFor(() =>
      expect(readWorkspaceFile).toHaveBeenCalledWith(1, 'b.py'),
    )
    await act(async () => {
      save.reject(conflictError())
    })
    expect(screen.queryByRole('status')).toBeNull()

    // Its own tab holds the conflict, but nothing is actionable until that
    // file's refetch lands and gives it a file again.
    await user.click(screen.getByRole('tab', { name: 'a.py' }))
    expect(screen.queryByRole('status')).toBeNull()

    await act(async () => {
      laterA.resolve({ ...fileA, content: 'other\n', revision: 'r2' })
    })
    // The fetch finds a still-dirty buffer on a moved revision: the conflict
    // is raised again, now with a file to act on.
    const banner = await screen.findByRole('status')
    expect(banner.textContent).toContain('a.py')
    expect(content()?.textContent).toBe('x')
  })

  it('shows no banner for an active file that has not loaded yet', async () => {
    const laterA = deferred<typeof fileA>()
    let aReads = 0
    vi.mocked(readWorkspaceFile).mockImplementation(async (_threadId, path) => {
      if (path === 'b.py') return fileB
      aReads++
      return aReads === 1 ? fileA : laterA.promise
    })
    vi.mocked(writeWorkspaceFile).mockRejectedValueOnce(conflictError())
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}a{/Control}x{Control>}s{/Control}')
    await screen.findByRole('status')

    // Leave and come back: the pane has no file for a.py until its refetch
    // lands, so the banner stays away instead of showing a dead button.
    await user.click(screen.getByRole('button', { name: 'b.py' }))
    await screen.findByRole('tab', { name: 'b.py' })
    await user.click(screen.getByRole('tab', { name: 'a.py' }))
    await waitFor(() =>
      expect(readWorkspaceFile).toHaveBeenCalledTimes(3),
    )
    expect(screen.queryByRole('status')).toBeNull()
    await act(async () => {})
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('refuses Keep mine for a conflict whose file is no longer text', async () => {
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}a{/Control}x')

    // The disk turned binary under the typed text; the GET reports it as
    // read-only, with no content to reload.
    vi.mocked(readWorkspaceFile).mockResolvedValue({
      ...fileA,
      content: '',
      size: 6,
      binary: true,
      revision: 'r2',
      writable: false,
      read_only_reason: 'binary',
    })
    await user.click(screen.getByRole('button', { name: 'Refresh files' }))
    const banner = await screen.findByRole('status')

    // The refusal is stated, not silent: the backend would take the text, so
    // the pane is what says no — and it says why.
    expect(banner.textContent).toContain('no longer text')
    expect(banner.textContent).toContain('cannot be saved here')
    const keep = screen.getByRole('button', { name: 'Keep mine' })
    expect((keep as HTMLButtonElement).disabled).toBe(true)
    expect(keep.getAttribute('title')).toBe('binary')
    expect(
      screen.queryByRole('button', { name: 'Reload their version' }),
    ).toBeNull()

    await user.click(keep)
    // Nothing was written over a file the user never saw, and the typed text
    // is still the buffer's: the tab stays dirty.
    expect(writeWorkspaceFile).not.toHaveBeenCalled()
    expect(screen.getByText('Preview not available')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'a.py' }).textContent).toContain(
      '●',
    )
  })

  it('keeps mine recreates a file deleted under unsaved text', async () => {
    vi.mocked(writeWorkspaceFile).mockResolvedValue({
      ...fileA,
      content: 'x\n',
      revision: 'r3',
    })
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}a{/Control}x')

    vi.mocked(readWorkspaceFile).mockRejectedValue(
      new ApiError(404, 'file not found'),
    )
    await user.click(screen.getByRole('button', { name: 'Refresh files' }))
    const banner = await screen.findByRole('status')
    expect(banner.textContent).toContain('was deleted on disk')

    const keep = screen.getByRole('button', { name: 'Keep mine' })
    expect((keep as HTMLButtonElement).disabled).toBe(false)
    await user.click(keep)

    // The 404 path synthesises a writable file, so the save expects "absent"
    // and the server recreates the file only while it is still gone.
    await waitFor(() =>
      expect(vi.mocked(writeWorkspaceFile).mock.calls[0]).toEqual([
        1,
        'a.py',
        'x\n',
        null,
      ]),
    )
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(
      screen.getByRole('tab', { name: 'a.py' }).textContent,
    ).not.toContain('●')
  })

  it('reload their version clears the save error beside it', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      vi.mocked(writeWorkspaceFile)
        .mockRejectedValueOnce(conflictError())
        .mockRejectedValueOnce(new ApiError(500, 'disk is on fire'))
      const user = userEvent.setup()
      const { container } = renderPane()
      await user.click(await screen.findByRole('button', { name: 'a.py' }))
      await screen.findByRole('tab', { name: 'a.py' })
      const content = () => container.querySelector('.cm-content')
      await waitFor(() => expect(content()).not.toBeNull())
      await user.click(content() as HTMLElement)
      await user.keyboard('{Control>}a{/Control}x{Control>}s{/Control}')
      await screen.findByRole('status')

      // Keep mine fails, so the failure and the conflict stand together.
      await user.click(screen.getByRole('button', { name: 'Keep mine' }))
      expect((await screen.findByRole('alert')).textContent).toContain(
        'disk is on fire',
      )
      expect(screen.getByRole('status')).toBeTruthy()

      await user.click(
        screen.getByRole('button', { name: 'Reload their version' }),
      )

      // Freshly reloaded text never carries the old save's failure.
      await waitFor(() => expect(content()?.textContent).toBe('other'))
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByRole('status')).toBeNull()
    } finally {
      confirm.mockRestore()
    }
  })

  it('drops a late 409 for a buffer that is clean again', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      const second = deferred<typeof fileA>()
      vi.mocked(writeWorkspaceFile)
        .mockRejectedValueOnce(conflictError())
        .mockReturnValueOnce(second.promise)
      const user = userEvent.setup()
      const { container } = renderPane()
      await user.click(await screen.findByRole('button', { name: 'a.py' }))
      await screen.findByRole('tab', { name: 'a.py' })
      const content = () => container.querySelector('.cm-content')
      await waitFor(() => expect(content()).not.toBeNull())
      await user.click(content() as HTMLElement)
      await user.keyboard('{Control>}a{/Control}x{Control>}s{/Control}')
      await screen.findByRole('status')

      // Keep mine is on the wire when the user takes the disk's version.
      await user.click(screen.getByRole('button', { name: 'Keep mine' }))
      await waitFor(() => expect(writeWorkspaceFile).toHaveBeenCalledTimes(2))
      await user.click(
        screen.getByRole('button', { name: 'Reload their version' }),
      )
      await waitFor(() => expect(content()?.textContent).toBe('other'))
      expect(screen.queryByRole('status')).toBeNull()

      // That stale save conflicts afterwards; the buffer is clean, so there is
      // nothing left to choose and no banner comes back.
      await act(async () => {
        second.reject(conflictError())
      })
      expect(screen.queryByRole('status')).toBeNull()
      expect(content()?.textContent).toBe('other')
    } finally {
      confirm.mockRestore()
    }
  })

  it('hides the banner while the diff view is open', async () => {
    vi.mocked(writeWorkspaceFile).mockRejectedValueOnce(conflictError())
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}a{/Control}x{Control>}s{/Control}')
    await screen.findByRole('status')

    await user.click(screen.getByRole('button', { name: 'Diff' }))
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())

    await user.click(screen.getByRole('button', { name: 'File' }))
    expect(await screen.findByRole('status')).toBeTruthy()
  })

  it('adopts a response that is no longer writable without another write', async () => {
    vi.mocked(writeWorkspaceFile)
      .mockRejectedValueOnce(conflictError())
      .mockResolvedValueOnce({
        ...fileA,
        content: 'x\n',
        revision: 'r3',
        writable: false,
        read_only_reason: 'binary',
      })
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}a{/Control}x{Control>}s{/Control}')
    await screen.findByRole('status')

    await user.click(screen.getByRole('button', { name: 'Keep mine' }))
    await waitFor(() => expect(writeWorkspaceFile).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())

    // One attempt, one write: a read-only answer never starts another save.
    await act(async () => {})
    expect(writeWorkspaceFile).toHaveBeenCalledTimes(2)
    expect(content()?.textContent).toBe('x')
  })

  it('shows a save error for its own file only', async () => {
    vi.mocked(readWorkspaceFile).mockImplementation(async (_threadId, path) =>
      path === 'b.py' ? fileB : fileA,
    )
    vi.mocked(writeWorkspaceFile).mockRejectedValueOnce(
      new ApiError(500, 'disk is on fire'),
    )
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('{Control>}a{/Control}x{Control>}s{/Control}')

    const notice = await screen.findByRole('alert')
    expect(notice.textContent).toContain('disk is on fire')
    expect(content()?.textContent).toBe('x')

    await user.click(screen.getByRole('button', { name: 'b.py' }))
    await screen.findByRole('tab', { name: 'b.py' })
    await waitFor(() => expect(content()?.textContent).toContain('b'))
    expect(screen.queryByRole('alert')).toBeNull()

    await user.click(screen.getByRole('tab', { name: 'a.py' }))
    expect((await screen.findByRole('alert')).textContent).toContain(
      'disk is on fire',
    )
    expect(content()?.textContent).toBe('x')
  })

  it('asks before closing a dirty tab', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    try {
      const user = userEvent.setup()
      const { container } = renderPane()
      await user.click(await screen.findByRole('button', { name: 'a.py' }))
      await screen.findByRole('tab', { name: 'a.py' })
      const content = () => container.querySelector('.cm-content')
      await waitFor(() => expect(content()).not.toBeNull())
      await user.click(content() as HTMLElement)
      await user.keyboard('X')
      expect(screen.getByRole('tab', { name: 'a.py' }).textContent).toContain(
        '●',
      )

      // Declined: the tab and the typed text stay, dot and all.
      await user.click(screen.getByRole('button', { name: 'Close a.py' }))
      expect(confirm).toHaveBeenCalledWith('Discard unsaved changes to a.py?')
      expect(screen.getByRole('tab', { name: 'a.py' })).toBeTruthy()
      expect(screen.getByRole('tab', { name: 'a.py' }).textContent).toContain(
        '●',
      )

      // Accepted: the tab goes and so does its buffer.
      confirm.mockReturnValue(true)
      await user.click(screen.getByRole('button', { name: 'Close a.py' }))
      expect(screen.queryByRole('tab', { name: 'a.py' })).toBeNull()

      // Reopening reads the server's text again: the buffer is gone.
      await user.click(await screen.findByRole('button', { name: 'a.py' }))
      await screen.findByRole('tab', { name: 'a.py' })
      await waitFor(() =>
        expect(content()?.textContent).toContain('print(1)'),
      )
      expect(content()?.textContent).not.toContain('X')
      expect(
        screen.getByRole('tab', { name: 'a.py' }).textContent,
      ).not.toContain('●')
    } finally {
      confirm.mockRestore()
    }
  })

  it('closes a clean tab without asking', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      const user = userEvent.setup()
      const { container } = renderPane()
      await user.click(await screen.findByRole('button', { name: 'a.py' }))
      await screen.findByRole('tab', { name: 'a.py' })
      await waitFor(() =>
        expect(container.querySelector('.cm-content')?.textContent).toContain(
          'print(1)',
        ),
      )

      await user.click(screen.getByRole('button', { name: 'Close a.py' }))

      expect(confirm).not.toHaveBeenCalled()
      expect(screen.queryByRole('tab', { name: 'a.py' })).toBeNull()
      expect(screen.getByText('Select a file')).toBeTruthy()
    } finally {
      confirm.mockRestore()
    }
  })

  it('closing a dirty tab drops the conflict it held', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      vi.mocked(writeWorkspaceFile).mockRejectedValueOnce(conflictError())
      const user = userEvent.setup()
      const { container } = renderPane()
      await user.click(await screen.findByRole('button', { name: 'a.py' }))
      await screen.findByRole('tab', { name: 'a.py' })
      const content = () => container.querySelector('.cm-content')
      await waitFor(() => expect(content()).not.toBeNull())
      await user.click(content() as HTMLElement)
      await user.keyboard('{Control>}a{/Control}x{Control>}s{/Control}')
      await screen.findByRole('status')

      await user.click(screen.getByRole('button', { name: 'Close a.py' }))

      // The conflict belonged to a tab that no longer exists: it must not
      // survive into a fresh open of the same path.
      expect(screen.queryByRole('status')).toBeNull()
      expect(screen.queryByRole('tab', { name: 'a.py' })).toBeNull()
      await user.click(await screen.findByRole('button', { name: 'a.py' }))
      await screen.findByRole('tab', { name: 'a.py' })
      await waitFor(() =>
        expect(content()?.textContent).toContain('print(1)'),
      )
      expect(screen.queryByRole('status')).toBeNull()
      expect(writeWorkspaceFile).toHaveBeenCalledTimes(1)
    } finally {
      confirm.mockRestore()
    }
  })

  it('closing a dirty tab drops the save error it held', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      vi.mocked(writeWorkspaceFile).mockRejectedValueOnce(
        new ApiError(500, 'disk is on fire'),
      )
      const user = userEvent.setup()
      const { container } = renderPane()
      await user.click(await screen.findByRole('button', { name: 'a.py' }))
      await screen.findByRole('tab', { name: 'a.py' })
      const content = () => container.querySelector('.cm-content')
      await waitFor(() => expect(content()).not.toBeNull())
      await user.click(content() as HTMLElement)
      await user.keyboard('{Control>}a{/Control}x{Control>}s{/Control}')
      expect((await screen.findByRole('alert')).textContent).toContain(
        'disk is on fire',
      )

      await user.click(screen.getByRole('button', { name: 'Close a.py' }))
      expect(screen.queryByRole('alert')).toBeNull()

      // A fresh open of the path is not carrying the closed tab's failure.
      await user.click(await screen.findByRole('button', { name: 'a.py' }))
      await screen.findByRole('tab', { name: 'a.py' })
      await waitFor(() =>
        expect(content()?.textContent).toContain('print(1)'),
      )
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      confirm.mockRestore()
    }
  })

  it('keeps a dirty path that vanished from the listing', async () => {
    const user = userEvent.setup()
    const { container } = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('X')
    expect(screen.getByRole('tab', { name: 'a.py' }).textContent).toContain('●')

    vi.mocked(listWorkspaceFiles).mockResolvedValue({
      ...listing,
      files: ['b.py'],
    })
    await user.click(screen.getByRole('button', { name: 'Refresh files' }))

    // The tree has reconciled without a.py, but its unsaved text keeps its tab.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'a.py' })).toBeNull(),
    )
    expect(screen.getByRole('tab', { name: 'a.py' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'a.py' }).textContent).toContain('●')
  })

  it('keeps the same path in two threads apart', async () => {
    const user = userEvent.setup()
    const view = renderPane()
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => view.container.querySelector('.cm-content')
    await waitFor(() => expect(content()).not.toBeNull())
    await user.click(content() as HTMLElement)
    await user.keyboard('X')
    expect(screen.getByRole('tab', { name: 'a.py' }).textContent).toContain('●')

    // Thread 2 has the same relative path open; its own buffer is untouched.
    localStorage.setItem(
      'chatbot.codeTabs.2',
      JSON.stringify({ open: ['a.py'], active: 'a.py' }),
    )
    view.rerender(
      <CodePane
        threadId={2}
        treeCollapsed={false}
        onToggleTree={noop}
        onExpandTree={noop}
        paneMenu={null}
        openRequest={null}
        onOpenRequestHandled={noop}
      />,
    )
    await waitFor(() =>
      expect(readWorkspaceFile).toHaveBeenCalledWith(2, 'a.py'),
    )
    await waitFor(() =>
      expect(content()?.textContent).toContain('print(1)'),
    )
    expect(content()?.textContent).not.toContain('X')
    expect(
      screen.getByRole('tab', { name: 'a.py' }).textContent,
    ).not.toContain('●')
  })
})
