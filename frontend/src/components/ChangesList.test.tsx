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
})
