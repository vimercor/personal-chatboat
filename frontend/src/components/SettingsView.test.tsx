import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SettingsView } from './SettingsView'
import type { Agent } from '../types'

vi.mock('./OpenCodeAgentPanel', () => ({
  OpenCodeAgentPanel: () => <div data-testid="opencode-agent-panel" />,
}))

vi.mock('./EnhanceSettings', () => ({
  EnhanceSettings: () => <div data-testid="enhance-settings" />,
}))

vi.mock('./WorkspaceRootsSettings', () => ({
  WorkspaceRootsSettings: () => <div data-testid="workspace-roots-settings" />,
}))

vi.mock('./ProviderSettings', () => ({
  ProviderSettings: () => <div data-testid="provider-settings" />,
}))

vi.mock('./SuggestionsModelSettings', () => ({
  SuggestionsModelSettings: () => <div data-testid="suggestions-model-settings" />,
}))

const agent: Agent = {
  id: 1,
  name: 'Assistant',
  system_prompt: 'be helpful',
  model: 'openai/gpt-4o-mini',
  temperature: 0.7,
  created_at: '2026-01-01T00:00:00Z',
}

function setup(overrides: Partial<Parameters<typeof SettingsView>[0]> = {}) {
  const props = {
    agents: [agent],
    config: {
      workspace: '/home/vito',
      default_workspace: '/home/vito/.opencode-workspace',
      allowed_roots: ['/home/vito'],
      agents: ['ask-chat', 'build-chat', 'plan-chat', 'review-chat'],
      default_agent: 'ask-chat',
    },
    onNewAgent: vi.fn(),
    onEditAgent: vi.fn(),
    onDeleteAgent: vi.fn(),
    theme: 'light' as const,
    onThemeChange: vi.fn(),
    ...overrides,
  }
  const { container } = render(<SettingsView {...props} />)
  return { ...props, container }
}

beforeEach(cleanup)

describe('SettingsView', () => {
  it('test_lists_agents_workspace_and_provider', () => {
    setup()

    expect(screen.getByText('Assistant')).toBeTruthy()
    expect(screen.getByText('/home/vito/.opencode-workspace')).toBeTruthy()
    expect(screen.getByText('/home/vito')).toBeTruthy()
    expect(screen.getByTestId('opencode-agent-panel')).toBeTruthy()
    expect(screen.getByTestId('provider-settings')).toBeTruthy()
  })

  it('renders the follow-up suggestions section', () => {
    setup()

    expect(screen.getByTestId('suggestions-model-settings')).toBeTruthy()
    expect(
      screen.getByRole('heading', { name: 'Follow-up suggestions' }),
    ).toBeTruthy()
  })

  it('shows a Home / Settings breadcrumb that navigates back to Home', async () => {
    const props = setup({ onHome: vi.fn() })

    const trail = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(trail).getByRole('heading', { name: 'Settings' })).toBeTruthy()

    await userEvent.click(within(trail).getByRole('button', { name: 'Home' }))
    expect(props.onHome).toHaveBeenCalledTimes(1)
  })

  it('test_local_chats_section_is_gone', () => {
    setup()

    expect(screen.queryByRole('heading', { name: 'Local chats' })).toBeNull()
    expect(screen.queryByText('Lunch plans')).toBeNull()
  })

  it('renders agent rows as full agent cards', () => {
    setup({ agents: [{ ...agent, memory_key: 'assistant-key' }] })

    const editButton = screen.getByRole('button', {
      name: 'Edit agent Assistant',
    })
    const row = editButton.closest('li') as HTMLElement
    expect(row.querySelector('[data-variant="full"]')).toBeTruthy()
    expect(within(row).getByTestId('agent-provider-pill').textContent).toBe(
      'openai',
    )
    expect(within(row).getByText('assistant-key')).toBeTruthy()
    expect(
      within(row).getByText('openai/gpt-4o-mini').className,
    ).toContain('font-mono')
    expect(within(row).getByText(/temperature/i).textContent).toContain('0.7')
  })

  it('test_agent_actions_are_wired', async () => {
    const props = setup()

    await userEvent.click(screen.getByRole('button', { name: /new agent/i }))
    await userEvent.click(screen.getByRole('button', { name: 'Edit agent Assistant' }))

    expect(props.onNewAgent).toHaveBeenCalled()
    expect(props.onEditAgent).toHaveBeenCalledWith(agent)
  })

  it('aligns Settings content to the chat column', () => {
    const props = setup()

    expect(props.container.querySelector('main .max-w-\\[945px\\]')).toBeTruthy()
  })

  it('test_appearance_section_reports_a_theme_choice', async () => {
    const props = setup()

    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeTruthy()
    await userEvent.click(screen.getByRole('radio', { name: /Dark — neutral/ }))

    expect(props.onThemeChange).toHaveBeenCalledWith('dark-neutral')
  })
})
