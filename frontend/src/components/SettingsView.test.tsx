import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SettingsView } from './SettingsView'
import type { Agent, Thread } from '../types'

vi.mock('./OpenCodeAgentPanel', () => ({
  OpenCodeAgentPanel: () => <div data-testid="opencode-agent-panel" />,
}))

vi.mock('./EnhanceSettings', () => ({
  EnhanceSettings: () => <div data-testid="enhance-settings" />,
}))

vi.mock('./WorkspaceRootsSettings', () => ({
  WorkspaceRootsSettings: () => <div data-testid="workspace-roots-settings" />,
}))

const agent: Agent = {
  id: 1,
  name: 'Assistant',
  system_prompt: 'be helpful',
  model: 'openai/gpt-4o-mini',
  temperature: 0.7,
  created_at: '2026-01-01T00:00:00Z',
}

const localThread: Thread = {
  id: 10,
  agent_id: 1,
  title: 'Lunch plans',
  engine: 'openrouter',
  created_at: new Date().toISOString(),
}

function setup(overrides: Partial<Parameters<typeof SettingsView>[0]> = {}) {
  const props = {
    agents: [agent],
    localThreads: [localThread],
    config: {
      workspace: '/home/vito',
      default_workspace: '/home/vito/.opencode-workspace',
      allowed_roots: ['/home/vito'],
      agents: ['ask-chat', 'build-chat', 'plan-chat', 'review-chat'],
      default_agent: 'ask-chat',
    },
    onNewChat: vi.fn(),
    onNewAgent: vi.fn(),
    onEditAgent: vi.fn(),
    onDeleteAgent: vi.fn(),
    onSelectThread: vi.fn(),
    onRenameThread: vi.fn(),
    onDeleteThread: vi.fn(),
    theme: 'light' as const,
    onThemeChange: vi.fn(),
    ...overrides,
  }
  render(<SettingsView {...props} />)
  return props
}

beforeEach(cleanup)

describe('SettingsView', () => {
  it('test_lists_local_chats_agents_and_workspace_roots', () => {
    setup()

    expect(screen.getByText('Lunch plans')).toBeTruthy()
    expect(screen.getByText('Assistant')).toBeTruthy()
    expect(screen.getByText('/home/vito/.opencode-workspace')).toBeTruthy()
    expect(screen.getByText('/home/vito')).toBeTruthy()
    expect(screen.getByTestId('opencode-agent-panel')).toBeTruthy()
  })

  it('test_agent_actions_are_wired', async () => {
    const props = setup()

    await userEvent.click(screen.getByRole('button', { name: /new agent/i }))
    await userEvent.click(screen.getByRole('button', { name: 'Edit agent Assistant' }))

    expect(props.onNewAgent).toHaveBeenCalled()
    expect(props.onEditAgent).toHaveBeenCalledWith(agent)
  })

  it('test_appearance_section_reports_a_theme_choice', async () => {
    const props = setup()

    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeTruthy()
    await userEvent.click(screen.getByRole('radio', { name: /Dark — neutral/ }))

    expect(props.onThemeChange).toHaveBeenCalledWith('dark-neutral')
  })

  it('test_local_chat_opens_from_settings', async () => {
    const props = setup()

    await userEvent.click(screen.getByText('Lunch plans'))

    expect(props.onSelectThread).toHaveBeenCalledWith(10)
  })
})
