import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { OpenCodeThreadModal } from './OpenCodeThreadModal'

vi.mock('../api/opencode', () => ({
  getOpenCodeConfig: vi.fn(),
  listFolders: vi.fn(),
  createFolder: vi.fn(),
}))

import { getOpenCodeConfig, listFolders } from '../api/opencode'

describe('OpenCodeThreadModal', () => {
  beforeEach(() => {
    cleanup()
    vi.mocked(getOpenCodeConfig).mockReset()
    vi.mocked(listFolders).mockReset()
    vi.mocked(getOpenCodeConfig).mockResolvedValue({
      workspace: '/sandbox',
      default_workspace: '/sandbox',
      allowed_roots: ['/sandbox'],
      agents: ['ask-chat', 'build-chat'],
      default_agent: 'ask-chat',
    })
    vi.mocked(listFolders).mockImplementation(async (path?: string) =>
      path === '/sandbox/project'
        ? {
            path: '/sandbox/project',
            parent: '/sandbox',
            roots: ['/sandbox'],
            entries: [],
          }
        : {
            path: '/sandbox',
            parent: null,
            roots: ['/sandbox'],
            entries: [{ name: 'project', path: '/sandbox/project' }],
          },
    )
  })

  it('creates a thread with the selected agent and folder', async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined)
    const onClose = vi.fn()
    render(<OpenCodeThreadModal onCreate={onCreate} onClose={onClose} />)

    await waitFor(() => expect(screen.getByDisplayValue('/sandbox')).toBeTruthy())

    await userEvent.selectOptions(screen.getByLabelText(/agent/i), 'build-chat')
    await userEvent.click(screen.getByRole('button', { name: /browse/i }))
    await userEvent.click(
      await screen.findByRole('button', { name: 'Open folder project' }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Select folder' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith({
        agent: 'build-chat',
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
