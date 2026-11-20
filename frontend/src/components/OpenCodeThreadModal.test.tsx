import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { OpenCodeThreadModal } from './OpenCodeThreadModal'

vi.mock('../api/opencode', () => ({
  getOpenCodeConfig: vi.fn(),
}))

import { getOpenCodeConfig } from '../api/opencode'

describe('OpenCodeThreadModal', () => {
  beforeEach(() => {
    cleanup()
    vi.mocked(getOpenCodeConfig).mockReset()
    vi.mocked(getOpenCodeConfig).mockResolvedValue({
      workspace: '/sandbox',
      agents: ['build', 'plan'],
    })
  })

  it('creates a thread with the selected agent and workspace', async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined)
    const onClose = vi.fn()
    render(<OpenCodeThreadModal onCreate={onCreate} onClose={onClose} />)

    await waitFor(() => expect(screen.getByDisplayValue('/sandbox')).toBeTruthy())

    await userEvent.selectOptions(screen.getByLabelText(/agent/i), 'build')
    const workspace = screen.getByLabelText(/workspace/i)
    await userEvent.clear(workspace)
    await userEvent.type(workspace, '/sandbox/project')
    await userEvent.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith({
        agent: 'build',
        workspace: '/sandbox/project',
        title: undefined,
      }),
    )
    expect(onClose).toHaveBeenCalled()
  })

  it('surfaces a creation error and stays open', async () => {
    const onCreate = vi.fn().mockRejectedValue(new Error('workspace outside root'))
    const onClose = vi.fn()
    render(<OpenCodeThreadModal onCreate={onCreate} onClose={onClose} />)

    await waitFor(() => expect(screen.getByDisplayValue('/sandbox')).toBeTruthy())
    await userEvent.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() =>
      expect(screen.getByText('workspace outside root')).toBeTruthy(),
    )
    expect(onClose).not.toHaveBeenCalled()
  })
})
