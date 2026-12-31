import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ActiveRun } from '../api/runs'
import { RunInbox, type RunInboxProps } from './RunInbox'

const runs: ActiveRun[] = [
  {
    runId: 'r1',
    threadId: 10,
    threadTitle: 'Fix the build',
    engine: 'opencode',
    status: 'running',
    startedAt: '2026-01-01T00:00:00Z',
  },
  {
    runId: 'r2',
    threadId: 11,
    threadTitle: '',
    engine: 'openrouter',
    status: 'interrupted',
    startedAt: '2026-01-01T00:00:00Z',
  },
]

function setup(overrides: Partial<RunInboxProps> = {}) {
  const props: RunInboxProps = {
    runs,
    connection: 'online',
    activeThreadId: null,
    onOpen: vi.fn(),
    onStop: vi.fn(),
    ...overrides,
  }
  return { props, ...render(<RunInbox {...props} />) }
}

beforeEach(cleanup)

describe('RunInbox', () => {
  it('renders nothing when there are no runs and the connection is online', () => {
    const { container } = setup({ runs: [] })
    expect(container.firstChild).toBeNull()
  })

  it('lists each run with its title, status, and a Stop button', () => {
    setup()
    const inbox = screen.getByRole('region', { name: 'Background runs' })
    expect(inbox.getAttribute('data-testid')).toBe('run-inbox')
    expect(within(inbox).getByRole('heading', { name: 'Running' })).toBeTruthy()
    expect(within(inbox).getAllByRole('listitem')).toHaveLength(2)
    const first = within(inbox).getByRole('button', { name: 'Open Fix the build' })
    expect(first.textContent).toContain('Fix the build')
    expect(first.textContent).toContain('Running')
    expect(
      within(inbox).getByRole('button', { name: 'Open session' }).textContent,
    ).toContain('interrupted')
    expect(within(inbox).getByRole('button', { name: 'Stop Fix the build' })).toBeTruthy()
    expect(within(inbox).getByRole('button', { name: 'Stop session' })).toBeTruthy()
    expect(screen.queryByTestId('connection-state')).toBeNull()
  })

  it('calls the open and stop handlers', async () => {
    const { props } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Open Fix the build' }))
    expect(props.onOpen).toHaveBeenCalledWith(10)
    expect(props.onStop).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Stop Fix the build' }))
    expect(props.onStop).toHaveBeenCalledWith('r1')
  })

  it('marks the active thread row', () => {
    setup({ activeThreadId: 10 })
    const active = screen.getByRole('button', { name: 'Open Fix the build' })
    expect(active.getAttribute('aria-current')).toBe('true')
    expect(active.getAttribute('data-active')).toBe('true')
    const other = screen.getByRole('button', { name: 'Open session' })
    expect(other.hasAttribute('aria-current')).toBe(false)
    expect(other.hasAttribute('data-active')).toBe(false)
  })

  it('shows the reconnecting state even with no runs', () => {
    setup({ runs: [], connection: 'reconnecting' })
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('Reconnecting…')
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(status.getAttribute('data-testid')).toBe('connection-state')
    expect(screen.queryByRole('heading', { name: 'Running' })).toBeNull()
  })
})
