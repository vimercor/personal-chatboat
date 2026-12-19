import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FileTree } from './FileTree'

beforeEach(cleanup)

describe('FileTree', () => {
  it('expands a directory and opens a file', async () => {
    const onOpenFile = vi.fn()
    const user = userEvent.setup()
    render(
      <FileTree
        files={['src/a.ts', 'src/b.ts', 'README.md']}
        activePath={null}
        onOpenFile={onOpenFile}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'src' }))
    await user.click(screen.getByRole('button', { name: 'a.ts' }))
    expect(onOpenFile).toHaveBeenCalledWith('src/a.ts')
  })

  it('hides env files and marks the active path', () => {
    render(
      <FileTree
        files={['.env', '.env.local', 'src/a.ts']}
        activePath="src/a.ts"
        onOpenFile={() => {}}
      />,
    )
    expect(screen.queryByText('.env')).toBeNull()
    expect(screen.getByRole('button', { name: 'src' })).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'a.ts' }).getAttribute('aria-current'),
    ).toBe('true')
  })

  it('collapses an expanded directory', async () => {
    const user = userEvent.setup()
    render(
      <FileTree
        files={['src/a.ts']}
        activePath={null}
        onOpenFile={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: 'a.ts' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Collapse src' }))
    expect(screen.queryByRole('button', { name: 'a.ts' })).toBeNull()
  })
})
