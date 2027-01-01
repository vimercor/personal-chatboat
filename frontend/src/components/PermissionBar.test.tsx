import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PermissionBar } from './PermissionBar'
import type { PermissionRequest } from '../types'

function pending(
  id: string,
  overrides: Partial<PermissionRequest> = {},
): PermissionRequest {
  return {
    id,
    action: 'bash',
    resources: ['npm test'],
    status: 'pending',
    ...overrides,
  }
}

beforeEach(() => {
  cleanup()
})

describe('PermissionBar', () => {
  it('renders a pending request in the approval card and reports each decision', async () => {
    const user = userEvent.setup()
    const onReply = vi.fn()
    render(
      <PermissionBar
        permissions={[
          pending('per_1', {
            action: 'bash',
            resources: ['npm test', './scripts/build.sh'],
            message: 'Runs the test suite',
          }),
        ]}
        onReply={onReply}
      />,
    )

    expect(screen.getByRole('alert').getAttribute('aria-live')).toBe(
      'assertive',
    )
    expect(screen.getByText('Permission request')).toBeTruthy()
    expect(
      screen.getByText('The assistant is paused until you answer.'),
    ).toBeTruthy()
    expect(screen.getByText('Run a command')).toBeTruthy()
    expect(screen.getByText('bash')).toBeTruthy()
    expect(screen.getByText('This will allow')).toBeTruthy()
    expect(screen.getByText('npm test')).toBeTruthy()
    expect(screen.getByText('./scripts/build.sh')).toBeTruthy()
    expect(screen.getByText('Runs the test suite')).toBeTruthy()
    expect(screen.queryByText(/waiting/)).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Allow once' }))
    expect(onReply).toHaveBeenLastCalledWith('per_1', 'once')

    await user.click(screen.getByRole('button', { name: 'Always allow' }))
    expect(onReply).toHaveBeenLastCalledWith('per_1', 'always')

    await user.click(screen.getByRole('button', { name: 'Deny' }))
    expect(onReply).toHaveBeenLastCalledWith('per_1', 'reject')
  })

  it('humanizes known actions and falls back to the raw action', () => {
    render(
      <PermissionBar
        permissions={[
          pending('per_1', { action: 'edit', resources: ['a.ts'] }),
          pending('per_2', { action: 'webfetch', resources: ['https://x.test'] }),
          pending('per_3', { action: 'custom_action', resources: ['thing'] }),
        ]}
        onReply={vi.fn()}
      />,
    )

    expect(screen.getByText('Edit files')).toBeTruthy()
    expect(screen.getByText('Fetch a URL')).toBeTruthy()
    expect(screen.getAllByText('edit').length).toBeGreaterThan(0)
    expect(screen.getAllByText('webfetch').length).toBeGreaterThan(0)
    // Fallback title and raw mono pill both show the raw action.
    expect(screen.getAllByText('custom_action')).toHaveLength(2)
  })

  it('omits the allow section when a request has no resources', () => {
    render(
      <PermissionBar
        permissions={[pending('per_1', { resources: [] })]}
        onReply={vi.fn()}
      />,
    )

    expect(screen.queryByText('This will allow')).toBeNull()
  })

  it('shows how many requests are waiting when there are several', () => {
    render(
      <PermissionBar
        permissions={[pending('per_1'), pending('per_2', { action: 'edit' })]}
        onReply={vi.fn()}
      />,
    )

    expect(screen.getByText(/\(2 waiting\)/)).toBeTruthy()
  })

  it('shows only pending requests when some are resolved', () => {
    render(
      <PermissionBar
        permissions={[
          pending('per_1', { action: 'bash' }),
          {
            ...pending('per_2', { action: 'edit', resources: ['x.ts'] }),
            status: 'resolved',
            decision: 'once',
          },
        ]}
        onReply={vi.fn()}
      />,
    )

    expect(screen.getByText('Run a command')).toBeTruthy()
    expect(screen.queryByText('Edit files')).toBeNull()
    expect(screen.queryByText(/waiting/)).toBeNull()
  })

  it('renders nothing when every request is resolved', () => {
    render(
      <PermissionBar
        permissions={[
          { ...pending('per_1'), status: 'resolved', decision: 'once' },
        ]}
        onReply={vi.fn()}
      />,
    )

    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('caps the card and resource list with internal scrolling', () => {
    render(
      <PermissionBar
        permissions={[pending('per_1', { resources: ['npm test', 'npm run build'] })]}
        onReply={vi.fn()}
      />,
    )

    const shell = screen.getByRole('alert')
    expect(shell.className).toContain('max-h-[40dvh]')
    expect(shell.className).toContain('overflow-y-auto')

    const list = screen.getByRole('list')
    expect(list.className).toContain('max-h-[10rem]')
    expect(list.className).toContain('overflow-y-auto')
  })
})
