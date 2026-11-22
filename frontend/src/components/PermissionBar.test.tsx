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
  it('renders a pending request and reports each decision', async () => {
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

    expect(screen.getByText('Permission needed')).toBeTruthy()
    expect(screen.getByText('bash')).toBeTruthy()
    expect(screen.getByText(/npm test/)).toBeTruthy()
    expect(screen.getByText(/\.\/scripts\/build\.sh/)).toBeTruthy()
    expect(screen.getByText('Runs the test suite')).toBeTruthy()
    expect(screen.queryByText(/waiting/)).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Allow once' }))
    expect(onReply).toHaveBeenLastCalledWith('per_1', 'once')

    await user.click(screen.getByRole('button', { name: 'Always allow' }))
    expect(onReply).toHaveBeenLastCalledWith('per_1', 'always')

    await user.click(screen.getByRole('button', { name: 'Deny' }))
    expect(onReply).toHaveBeenLastCalledWith('per_1', 'reject')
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
})
