import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FolderPicker } from './FolderPicker'

vi.mock('../api/opencode', () => ({
  listFolders: vi.fn(),
  createFolder: vi.fn(),
}))

import { createFolder, listFolders } from '../api/opencode'

const home = {
  path: '/home/vito',
  parent: null,
  roots: ['/home/vito'],
  entries: [{ name: 'code', path: '/home/vito/code' }],
}

const code = {
  path: '/home/vito/code',
  parent: '/home/vito',
  roots: ['/home/vito'],
  entries: [{ name: 'project', path: '/home/vito/code/project' }],
}

describe('FolderPicker', () => {
  beforeEach(() => {
    cleanup()
    vi.mocked(listFolders).mockReset()
    vi.mocked(createFolder).mockReset()
    vi.mocked(listFolders).mockResolvedValue(home)
  })

  it('browses into a folder and selects it', async () => {
    const onSelect = vi.fn()
    vi.mocked(listFolders).mockReset()
    vi.mocked(listFolders).mockResolvedValueOnce(home).mockResolvedValueOnce(code)
    render(<FolderPicker onSelect={onSelect} onClose={vi.fn()} />)

    await userEvent.click(await screen.findByRole('button', { name: 'Open folder code' }))
    await waitFor(() =>
      expect(listFolders).toHaveBeenLastCalledWith('/home/vito/code'),
    )
    await screen.findByRole('button', { name: 'Open folder project' })

    await userEvent.click(screen.getByRole('button', { name: 'Select folder' }))

    expect(onSelect).toHaveBeenCalledWith('/home/vito/code')
  })

  it('creates a folder and selects it as the working directory', async () => {
    const onSelect = vi.fn()
    const created = { name: 'newproj', path: '/home/vito/newproj' }
    vi.mocked(createFolder).mockResolvedValue(created)
    render(<FolderPicker onSelect={onSelect} onClose={vi.fn()} />)

    await screen.findByRole('button', { name: 'Open folder code' })
    await userEvent.type(screen.getByLabelText('New folder name'), 'newproj')
    vi.mocked(listFolders).mockResolvedValue({
      path: '/home/vito/newproj',
      parent: '/home/vito',
      roots: ['/home/vito'],
      entries: [],
    })
    await userEvent.click(screen.getByRole('button', { name: 'New folder' }))

    await waitFor(() =>
      expect(createFolder).toHaveBeenCalledWith('/home/vito', 'newproj'),
    )
    await waitFor(() =>
      expect(
        (screen.getByLabelText('Folder path') as HTMLInputElement).value,
      ).toBe('/home/vito/newproj'),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Select folder' }))

    expect(onSelect).toHaveBeenCalledWith('/home/vito/newproj')
  })

  it('surfaces a rejected path and stays usable', async () => {
    vi.mocked(listFolders).mockRejectedValue(new Error('path must be inside ~'))
    render(<FolderPicker onSelect={vi.fn()} onClose={vi.fn()} />)

    expect(await screen.findByText('path must be inside ~')).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: 'Select folder' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
  })

  it('navigates up via the parent row', async () => {
    vi.mocked(listFolders).mockResolvedValueOnce(code)
    render(<FolderPicker initialPath="/home/vito/code" onSelect={vi.fn()} onClose={vi.fn()} />)

    await userEvent.click(
      await screen.findByRole('button', { name: 'Go to parent folder' }),
    )

    await waitFor(() =>
      expect(listFolders).toHaveBeenLastCalledWith('/home/vito'),
    )
  })
})
