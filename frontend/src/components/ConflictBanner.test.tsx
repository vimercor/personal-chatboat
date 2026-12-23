import { describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ConflictBanner } from './ConflictBanner'
import type { ConflictState } from '../api/opencode'
// The source guard: a banner may only use theme tokens, never raw colours.
import source from './ConflictBanner.tsx?raw'

const HEX = /#[0-9a-fA-F]{3,8}\b/
const RGB = /\brgba?\(/

const normal: ConflictState = {
  path: 'src/a.py',
  revision: 'r2',
  content: 'other\n',
  size: 6,
  binary: false,
  too_large: false,
  deleted: false,
}

describe('ConflictBanner', () => {
  it('offers both choices for a normal conflict', async () => {
    cleanup()
    const onKeepMine = vi.fn()
    const onReloadTheir = vi.fn()
    render(
      <ConflictBanner
        conflict={normal}
        onKeepMine={onKeepMine}
        onReloadTheir={onReloadTheir}
      />,
    )
    const user = userEvent.setup()
    const banner = screen.getByRole('status')
    // The sentence is built from the conflict's fields, never the error's
    // hardcoded "file changed on disk".
    expect(banner.textContent).toContain(normal.path)
    expect(banner.textContent).toContain('changed on disk')
    expect(banner.textContent).not.toContain('file changed on disk')

    await user.click(screen.getByRole('button', { name: 'Keep mine' }))
    await user.click(
      screen.getByRole('button', { name: 'Reload their version' }),
    )
    expect(onKeepMine).toHaveBeenCalledTimes(1)
    expect(onReloadTheir).toHaveBeenCalledTimes(1)
  })

  it('offers only Keep mine when the file was deleted', () => {
    cleanup()
    render(
      <ConflictBanner
        conflict={{
          ...normal,
          revision: null,
          content: null,
          size: 0,
          deleted: true,
        }}
        onKeepMine={vi.fn()}
        onReloadTheir={vi.fn()}
      />,
    )
    const banner = screen.getByRole('status')
    expect(banner.textContent).toContain(normal.path)
    expect(banner.textContent).toContain('deleted')
    expect(screen.getByRole('button', { name: 'Keep mine' })).toBeTruthy()
    expect(
      screen.queryByRole('button', { name: 'Reload their version' }),
    ).toBeNull()
  })

  it('offers only Keep mine when there is no text to reload', () => {
    cleanup()
    render(
      <ConflictBanner
        conflict={{ ...normal, content: null, binary: true }}
        onKeepMine={vi.fn()}
        onReloadTheir={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: 'Keep mine' })).toBeTruthy()
    expect(
      screen.queryByRole('button', { name: 'Reload their version' }),
    ).toBeNull()
  })

  it('uses tokens, not raw colours', () => {
    expect(source).toContain('var(--danger-soft)')
    expect(source).toContain('var(--danger)')
    expect(source).not.toMatch(HEX)
    expect(source).not.toMatch(RGB)
  })
})
