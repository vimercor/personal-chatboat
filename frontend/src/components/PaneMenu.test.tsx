import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PaneMenu } from './PaneMenu'

beforeEach(cleanup)

const noop = () => {}

describe('PaneMenu', () => {
  it('moves a pane and closes', async () => {
    const onMoveLeft = vi.fn()
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(
      <PaneMenu
        label="Code pane"
        canMoveLeft
        canMoveRight={false}
        onMoveLeft={onMoveLeft}
        onMoveRight={() => {}}
        treeCollapsed={false}
        onToggleTree={() => {}}
        onClose={onClose}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Code pane menu' }))
    await user.click(screen.getByRole('menuitem', { name: 'Move left' }))
    expect(onMoveLeft).toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Code pane menu' }))
    expect(screen.getByRole('menuitem', { name: 'Move right' }).getAttribute('aria-disabled')).toBe('true')
    await user.click(screen.getByRole('menuitem', { name: 'Close editor' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('closes on Escape and outside click', async () => {
    const user = userEvent.setup()
    render(
      <div>
        <PaneMenu
          label="Code pane"
          canMoveLeft
          canMoveRight
          onMoveLeft={noop}
          onMoveRight={noop}
          treeCollapsed={false}
          onToggleTree={noop}
          onClose={noop}
        />
        <button type="button">Outside</button>
      </div>,
    )
    await user.click(screen.getByRole('button', { name: 'Code pane menu' }))
    expect(screen.getByRole('menu')).toBeTruthy()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Code pane menu' }))
    expect(screen.getByRole('menu')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Outside' }))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('labels the tree action from its state', async () => {
    const onToggleTree = vi.fn()
    const user = userEvent.setup()
    const { rerender } = render(
      <PaneMenu
        label="Code pane"
        canMoveLeft
        canMoveRight
        onMoveLeft={noop}
        onMoveRight={noop}
        treeCollapsed={false}
        onToggleTree={onToggleTree}
        onClose={noop}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Code pane menu' }))
    await user.click(screen.getByRole('menuitem', { name: 'Hide file tree' }))
    expect(onToggleTree).toHaveBeenCalled()

    rerender(
      <PaneMenu
        label="Code pane"
        canMoveLeft
        canMoveRight
        onMoveLeft={noop}
        onMoveRight={noop}
        treeCollapsed
        onToggleTree={onToggleTree}
        onClose={noop}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Code pane menu' }))
    expect(screen.getByRole('menuitem', { name: 'Show file tree' })).toBeTruthy()
  })

  it('renders only move actions for a pane without tree or close actions', async () => {
    const user = userEvent.setup()
    render(
      <PaneMenu
        label="Rail"
        canMoveLeft={false}
        canMoveRight
        onMoveLeft={noop}
        onMoveRight={noop}
        placement="top"
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Rail menu' }))
    expect(screen.getByRole('menuitem', { name: 'Move left' }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('menuitem', { name: 'Move right' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /file tree/i })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Close editor' })).toBeNull()
    expect(screen.getByRole('menu').className).toContain('bottom-full')
  })

  it('exposes trigger menu semantics', async () => {
    const user = userEvent.setup()
    render(
      <PaneMenu
        label="Chat"
        canMoveLeft={false}
        canMoveRight
        onMoveLeft={noop}
        onMoveRight={noop}
        treeCollapsed={false}
        onToggleTree={noop}
        onClose={noop}
      />,
    )
    const trigger = screen.getByRole('button', { name: 'Chat menu' })
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    await user.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('menuitem', { name: 'Move left' }).getAttribute('aria-disabled')).toBe('true')
  })
})
