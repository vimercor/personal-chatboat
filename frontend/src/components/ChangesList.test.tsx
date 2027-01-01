import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ChangesList } from './ChangesList'

const files = [
  { path: 'a.txt', status: 'M' as const },
  { path: 'b.txt', status: 'D' as const },
]

const noop = () => {}

beforeEach(cleanup)

describe('ChangesList', () => {
  it('renders one row per file with the letter and the path', () => {
    render(
      <ChangesList
        files={files}
        activePath={null}
        error={null}
        loading={false}
        onOpen={noop}
      />,
    )
    expect(screen.getByText('M')).toBeTruthy()
    expect(screen.getByText('a.txt')).toBeTruthy()
    expect(screen.getByText('D')).toBeTruthy()
    expect(screen.getByText('b.txt')).toBeTruthy()
  })

  it('marks the active path with aria-current', () => {
    render(
      <ChangesList
        files={files}
        activePath="a.txt"
        error={null}
        loading={false}
        onOpen={noop}
      />,
    )
    expect(
      screen.getByRole('button', { name: /a\.txt/ }).getAttribute('aria-current'),
    ).toBe('true')
    expect(
      screen.getByRole('button', { name: /b\.txt/ }).getAttribute('aria-current'),
    ).toBeNull()
  })

  it('opens a file on click', async () => {
    const onOpen = vi.fn()
    const user = userEvent.setup()
    render(
      <ChangesList
        files={files}
        activePath={null}
        error={null}
        loading={false}
        onOpen={onOpen}
      />,
    )
    await user.click(screen.getByRole('button', { name: /a\.txt/ }))
    expect(onOpen).toHaveBeenCalledWith('a.txt')
  })

  it('reports a clean working tree', () => {
    render(
      <ChangesList
        files={[]}
        activePath={null}
        error={null}
        loading={false}
        onOpen={noop}
      />,
    )
    expect(screen.getByText('Working tree clean')).toBeTruthy()
  })

  it('shows the error with role alert', () => {
    render(
      <ChangesList
        files={files}
        activePath={null}
        error="git is not installed"
        loading={false}
        onOpen={noop}
      />,
    )
    expect(screen.getByRole('alert').textContent).toContain(
      'git is not installed',
    )
  })

  it('shows a loading state', () => {
    render(
      <ChangesList
        files={[]}
        activePath={null}
        error={null}
        loading
        onOpen={noop}
      />,
    )
    expect(screen.getByText('Loading…')).toBeTruthy()
    expect(screen.queryByText('Working tree clean')).toBeNull()
  })

  it('renders tool-only files with a run badge and accent letter', async () => {
    const onOpen = vi.fn()
    const user = userEvent.setup()
    render(
      <ChangesList
        files={[]}
        toolFiles={[{ path: 'new.ts', status: 'A', tool: 'write' }]}
        activePath={null}
        error={null}
        loading={false}
        onOpen={onOpen}
      />,
    )
    const row = screen.getByRole('button', { name: /new\.ts/ }).closest('li')
    expect(row?.getAttribute('data-origin')).toBe('tool')
    const letter = screen.getByText('A')
    expect(letter.style.color).toBe('var(--accent)')
    const badge = screen.getByText('run')
    expect(badge.getAttribute('title')).toBe('Touched by write in this run')
    await user.click(screen.getByRole('button', { name: /new\.ts/ }))
    expect(onOpen).toHaveBeenCalledWith('new.ts')
  })

  it('merges a git and tool path into one row with git status and origin both', async () => {
    const onOpen = vi.fn()
    const user = userEvent.setup()
    render(
      <ChangesList
        files={[{ path: 'a.txt', status: 'D' }]}
        toolFiles={[{ path: 'a.txt', status: 'M', tool: 'edit' }]}
        activePath={null}
        error={null}
        loading={false}
        onOpen={onOpen}
      />,
    )
    expect(screen.getAllByRole('button', { name: /a\.txt/ })).toHaveLength(1)
    const row = screen.getByRole('button', { name: /a\.txt/ }).closest('li')
    expect(row?.getAttribute('data-origin')).toBe('both')
    expect(screen.getByText('D')).toBeTruthy()
    expect(screen.queryByText('M')).toBeNull()
    expect(screen.getByText('run')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /a\.txt/ }))
    expect(onOpen).toHaveBeenCalledWith('a.txt')
  })

  it('only reports clean when both git and tool lists are empty', () => {
    render(
      <ChangesList
        files={[]}
        toolFiles={[{ path: 'new.ts', status: 'A', tool: 'write' }]}
        activePath={null}
        error={null}
        loading={false}
        onOpen={noop}
      />,
    )
    expect(screen.queryByText('Working tree clean')).toBeNull()
    expect(screen.getByText('new.ts')).toBeTruthy()
  })

  it('keeps error and loading precedence over tool files', () => {
    const { rerender } = render(
      <ChangesList
        files={[]}
        toolFiles={[{ path: 'new.ts', status: 'A', tool: 'write' }]}
        activePath={null}
        error="git is not installed"
        loading={false}
        onOpen={noop}
      />,
    )
    expect(screen.getByRole('alert').textContent).toContain(
      'git is not installed',
    )
    expect(screen.queryByText('new.ts')).toBeNull()
    rerender(
      <ChangesList
        files={[]}
        toolFiles={[{ path: 'new.ts', status: 'A', tool: 'write' }]}
        activePath={null}
        error={null}
        loading
        onOpen={noop}
      />,
    )
    expect(screen.getByText('Loading…')).toBeTruthy()
    expect(screen.queryByText('new.ts')).toBeNull()
  })

  it('groups nested files into collapsible folders with counts', async () => {
    const user = userEvent.setup()
    const nested = [
      { path: 'src/api/a.ts', status: 'M' as const },
      { path: 'src/b.ts', status: 'A' as const },
      { path: 'README.md', status: 'M' as const },
    ]
    render(
      <ChangesList
        files={nested}
        activePath={null}
        error={null}
        loading={false}
        onOpen={noop}
      />,
    )
    const src = screen.getByRole('button', { name: /^src/ })
    expect(src.getAttribute('aria-expanded')).toBe('true')
    expect(src.textContent).toContain('2')
    expect(screen.getByRole('button', { name: /^api/ })).toBeTruthy()
    expect(screen.getByText('a.ts')).toBeTruthy()
    expect(screen.getByText('b.ts')).toBeTruthy()
    expect(screen.getByText('README.md')).toBeTruthy()

    await user.click(src)
    expect(src.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('a.ts')).toBeNull()
    expect(screen.queryByText('b.ts')).toBeNull()
    expect(screen.queryByRole('button', { name: /^api/ })).toBeNull()
    expect(screen.getByText('README.md')).toBeTruthy()

    await user.click(src)
    expect(src.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('a.ts')).toBeTruthy()

    const api = screen.getByRole('button', { name: /^api/ })
    expect(api.getAttribute('aria-expanded')).toBe('true')
    await user.click(api)
    expect(api.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('a.ts')).toBeNull()
    expect(screen.getByText('b.ts')).toBeTruthy()
  })

  it('opens nested files with their full path and keeps active highlighting', async () => {
    const onOpen = vi.fn()
    const user = userEvent.setup()
    render(
      <ChangesList
        files={[{ path: 'src/api/a.ts', status: 'M' }]}
        activePath="src/api/a.ts"
        error={null}
        loading={false}
        onOpen={onOpen}
      />,
    )
    const leaf = screen.getByRole('button', { name: /a\.ts/ })
    expect(leaf.getAttribute('aria-current')).toBe('true')
    expect(leaf.getAttribute('title')).toBe('src/api/a.ts')
    await user.click(leaf)
    expect(onOpen).toHaveBeenCalledWith('src/api/a.ts')
  })

  it('shows right-aligned churn with diff colours when present', () => {
    render(
      <ChangesList
        files={[
          {
            path: 'src/a.ts',
            status: 'M',
            additions: 12,
            deletions: 3,
          },
          { path: 'src/b.ts', status: 'M' },
        ]}
        activePath={null}
        error={null}
        loading={false}
        onOpen={noop}
      />,
    )
    const added = screen.getByText('+12')
    const removed = screen.getByText('−3')
    expect(added.style.color).toBe('var(--diff-add)')
    expect(removed.style.color).toBe('var(--diff-del)')
    const row = screen.getByRole('button', { name: /a\.ts/ })
    expect(row.textContent).toContain('+12')
    expect(row.textContent).toContain('−3')
    // No churn markers on the file without churn data.
    const plain = screen.getByRole('button', { name: /b\.ts/ })
    expect(plain.textContent).not.toContain('+')
    expect(plain.textContent).not.toContain('−')
  })

  it('shows the repo basename and branch in the header', () => {
    render(
      <ChangesList
        files={files}
        repo="/worktrees/b65d1d/feature-x"
        branch="feat/elements-phase-c"
        activePath={null}
        error={null}
        loading={false}
        onOpen={noop}
      />,
    )
    const header = screen.getByTestId('changes-repo-header')
    expect(header.textContent).toContain('feature-x')
    const repoName = screen.getByText('feature-x')
    expect(repoName.getAttribute('title')).toBe('/worktrees/b65d1d/feature-x')
    expect(screen.getByText('/worktrees/b65d1d')).toBeTruthy()
    const badge = screen.getByText('⎇ feat/elements-phase-c')
    expect(badge.getAttribute('title')).toBe('Current branch')
    expect(badge.style.color).toBe('var(--ink-muted)')
  })

  it('hides the branch pill when the branch is empty', () => {
    render(
      <ChangesList
        files={files}
        repo="/ws/repo"
        branch="   "
        activePath={null}
        error={null}
        loading={false}
        onOpen={noop}
      />,
    )
    expect(screen.getByText('repo')).toBeTruthy()
    expect(screen.queryByText(/⎇/)).toBeNull()
  })

  it('omits the repo header when repo and branch are absent', () => {
    render(
      <ChangesList
        files={files}
        repo={null}
        branch={null}
        activePath={null}
        error={null}
        loading={false}
        onOpen={noop}
      />,
    )
    expect(screen.queryByTestId('changes-repo-header')).toBeNull()
  })

  it('keeps the header on the clean state', () => {
    render(
      <ChangesList
        files={[]}
        repo="/ws/repo"
        branch="main"
        activePath={null}
        error={null}
        loading={false}
        onOpen={noop}
      />,
    )
    expect(screen.getByText('Working tree clean')).toBeTruthy()
    expect(screen.getByText('repo')).toBeTruthy()
    expect(screen.getByText('⎇ main')).toBeTruthy()
  })

  it('keeps the header on loading and error states', () => {
    const { rerender } = render(
      <ChangesList
        files={[]}
        repo="/ws/repo"
        branch="main"
        activePath={null}
        error={null}
        loading
        onOpen={noop}
      />,
    )
    expect(screen.getByText('Loading…')).toBeTruthy()
    expect(screen.getByText('repo')).toBeTruthy()
    expect(screen.getByText('⎇ main')).toBeTruthy()

    rerender(
      <ChangesList
        files={files}
        repo="/ws/repo"
        branch="main"
        activePath={null}
        error="git is not installed"
        loading={false}
        onOpen={noop}
      />,
    )
    expect(screen.getByRole('alert').textContent).toContain(
      'git is not installed',
    )
    expect(screen.getByText('repo')).toBeTruthy()
    expect(screen.getByText('⎇ main')).toBeTruthy()
  })

  it('keeps tool entries in the tree with a run badge and churn when merged', () => {
    render(
      <ChangesList
        files={[
          {
            path: 'src/api/a.ts',
            status: 'M',
            additions: 2,
            deletions: 1,
          },
        ]}
        toolFiles={[
          { path: 'src/api/a.ts', status: 'M', tool: 'edit' },
          { path: 'src/new.ts', status: 'A', tool: 'write' },
        ]}
        activePath={null}
        error={null}
        loading={false}
        onOpen={noop}
      />,
    )
    const src = screen.getByRole('button', { name: /^src/ })
    expect(src.textContent).toContain('2')
    const api = screen.getByRole('button', { name: /^api/ })
    expect(api.textContent).toContain('1')
    expect(screen.getAllByText('run')).toHaveLength(2)
    expect(screen.getByText('+2')).toBeTruthy()
    expect(screen.getByText('−1')).toBeTruthy()
    const newRow = screen.getByRole('button', { name: /new\.ts/ })
    expect(newRow.closest('li')?.getAttribute('data-origin')).toBe('tool')
  })
})
