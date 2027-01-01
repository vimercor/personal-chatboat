import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '../types'
import { NewChatMenu } from './NewChatMenu'

const assistant: Agent = {
  id: 1,
  name: 'Assistant',
  system_prompt: 'Be helpful.',
  model: 'deepseek/deepseek-v4.1-flash',
  temperature: 0.7,
  created_at: '2026-01-01T00:00:00Z',
}

const peer: Agent = {
  id: 12,
  name: '42 peer',
  system_prompt: 'Be a peer.',
  model: 'deepseek/deepseek-flash-latest',
  temperature: 0.7,
  created_at: '2026-01-01T00:00:00Z',
}

function setup(overrides: Partial<Parameters<typeof NewChatMenu>[0]> = {}) {
  const props = {
    agents: [assistant, peer],
    onNewChat: vi.fn(),
    children: <span>New chat</span>,
    ...overrides,
  }
  render(<NewChatMenu {...props} />)
  return props
}

beforeEach(cleanup)

describe('NewChatMenu', () => {
  it('creates with the only agent instead of asking', async () => {
    const props = setup({ agents: [assistant] })

    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))

    expect(props.onNewChat).toHaveBeenCalledWith(assistant)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('asks the app to make an agent when there is none', async () => {
    const props = setup({ agents: [] })

    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))

    expect(props.onNewChat).toHaveBeenCalledTimes(1)
    expect(props.onNewChat).toHaveBeenCalledWith(undefined)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('lists every chat agent with its model', async () => {
    setup()

    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))

    const menu = screen.getByRole('menu', { name: 'New chat with' })
    expect(menu).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /Assistant/ })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /42 peer/ })).toBeTruthy()
    expect(menu.textContent).toContain('deepseek/deepseek-flash-latest')
  })

  it('renders compact agent cards inside menu items', async () => {
    setup()

    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))

    const item = screen.getByRole('menuitem', { name: /42 peer/ })
    expect(item.querySelector('[data-variant="compact"]')).toBeTruthy()
    expect(within(item).getByText('42 peer')).toBeTruthy()
    expect(within(item).getByTestId('agent-provider-pill').textContent).toBe(
      'deepseek',
    )
    expect(within(item).queryByText(/temperature/i)).toBeNull()
  })

  it('creates with the agent that was picked', async () => {
    const props = setup()

    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))
    await userEvent.click(screen.getByRole('menuitem', { name: /42 peer/ }))

    expect(props.onNewChat).toHaveBeenCalledWith(peer)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('reports whether the menu is open', async () => {
    setup()
    const trigger = screen.getByRole('button', { name: 'New chat' })

    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu')

    await userEvent.click(trigger)

    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  })

  it('closes on Escape without creating anything', async () => {
    const props = setup()

    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))
    await userEvent.keyboard('{Escape}')

    expect(screen.queryByRole('menu')).toBeNull()
    expect(props.onNewChat).not.toHaveBeenCalled()
  })

  it('closes when the pointer goes elsewhere', async () => {
    setup()

    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))
    await userEvent.click(document.body)

    expect(screen.queryByRole('menu')).toBeNull()
  })
})
