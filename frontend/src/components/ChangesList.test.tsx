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
})
