import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../api/settings', () => ({
  getWorkspaceRoots: vi.fn(),
  updateWorkspaceRoots: vi.fn(),
}))

import { WorkspaceRootsSettings } from './WorkspaceRootsSettings'
import { getWorkspaceRoots, updateWorkspaceRoots } from '../api/settings'

const initial = {
  roots: ['/run/media'],
  allowed: ['/home/vito', '/run/media'],
  workspace: '/home/vito/.opencode-workspace',
}

beforeEach(() => {
  cleanup()
  vi.mocked(getWorkspaceRoots).mockReset()
  vi.mocked(updateWorkspaceRoots).mockReset()
  vi.mocked(getWorkspaceRoots).mockResolvedValue(initial)
})

describe('WorkspaceRootsSettings', () => {
  it('loads editable roots and the always-allowed list', async () => {
    render(<WorkspaceRootsSettings />)

    expect(await screen.findAllByText('/run/media')).toBeTruthy()
    expect(screen.getByText('/home/vito')).toBeTruthy()
    expect(screen.getByText('/home/vito/.opencode-workspace')).toBeTruthy()
  })

  it('adds a folder by appending it to the saved roots', async () => {
    vi.mocked(updateWorkspaceRoots).mockResolvedValue({
      ...initial,
      roots: ['/run/media', '/mnt/drive'],
      allowed: [...initial.allowed, '/mnt/drive'],
    })
    const user = userEvent.setup()
    render(<WorkspaceRootsSettings />)
    await screen.findAllByText('/run/media')

    await user.type(screen.getByLabelText('Add workspace folder'), '/mnt/drive')
    await user.click(screen.getByRole('button', { name: 'Add folder' }))

    expect(updateWorkspaceRoots).toHaveBeenCalledWith([
      '/run/media',
      '/mnt/drive',
    ])
    expect(await screen.findAllByText('/mnt/drive')).toBeTruthy()
  })

  it('removes a folder and saves the remaining roots', async () => {
    vi.mocked(updateWorkspaceRoots).mockResolvedValue({
      ...initial,
      roots: [],
      allowed: ['/home/vito', '/home/vito/.opencode-workspace'],
    })
    const user = userEvent.setup()
    render(<WorkspaceRootsSettings />)
    await screen.findAllByText('/run/media')

    await user.click(
      screen.getByRole('button', { name: 'Remove /run/media' }),
    )

    expect(updateWorkspaceRoots).toHaveBeenCalledWith([])
    expect(screen.queryByText('/run/media')).toBeNull()
  })

  it('shows the error when a save is rejected', async () => {
    vi.mocked(updateWorkspaceRoots).mockRejectedValue(
      new Error('/bad is not a directory'),
    )
    const user = userEvent.setup()
    render(<WorkspaceRootsSettings />)
    await screen.findAllByText('/run/media')

    await user.type(screen.getByLabelText('Add workspace folder'), '/bad')
    await user.click(screen.getByRole('button', { name: 'Add folder' }))

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      '/bad is not a directory',
    )
  })
})
