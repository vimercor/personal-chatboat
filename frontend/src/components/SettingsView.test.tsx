import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SettingsView } from './SettingsView'
import { ApiError } from '../api/client'
import type { Agent } from '../types'

vi.mock('../api/models', () => ({
  listModels: vi.fn().mockRejectedValue(new Error('down')),
}))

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

vi.mock('./CompactionModelSettings', () => ({
  CompactionModelSettings: () => <div data-testid="compaction-model-settings" />,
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
  const props: Parameters<typeof SettingsView>[0] = {
    agents: [agent],
    config: {
      workspace: '/home/vito',
      default_workspace: '/home/vito/.opencode-workspace',
      allowed_roots: ['/home/vito'],
      agents: ['ask-chat', 'build-chat', 'plan-chat', 'review-chat'],
      default_agent: 'ask-chat',
    },
    onCreateAgent: vi.fn().mockResolvedValue(undefined),
    onUpdateAgent: vi.fn().mockResolvedValue(undefined),
    onDeleteAgent: vi.fn().mockResolvedValue(undefined),
    theme: 'light' as const,
    onThemeChange: vi.fn(),
    ...overrides,
  }
  const { container } = render(<SettingsView {...props} />)
  return { ...props, container }
}

beforeEach(cleanup)

describe('SettingsView', () => {
  it('test_lists_agents_workspace_and_provider', async () => {
    setup()

    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeTruthy()
    expect(screen.getByTestId('provider-settings')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Agents' }))
    expect(screen.getByText('Assistant')).toBeTruthy()
    expect(screen.getByTestId('opencode-agent-panel')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Workspace' }))
    expect(screen.getByText('/home/vito/.opencode-workspace')).toBeTruthy()
    expect(screen.getByText('/home/vito')).toBeTruthy()
    expect(screen.getByTestId('workspace-roots-settings')).toBeTruthy()
  })

  it('renders the follow-up suggestions section', async () => {
    setup()

    await userEvent.click(screen.getByRole('button', { name: 'Models' }))

    expect(screen.getByTestId('enhance-settings')).toBeTruthy()
    expect(screen.getByTestId('compaction-model-settings')).toBeTruthy()
    expect(screen.getByTestId('suggestions-model-settings')).toBeTruthy()
    expect(
      screen.getByRole('heading', { name: 'Follow-up suggestions' }),
    ).toBeTruthy()
  })

  it('starts on General and switches tabs with aria-current', async () => {
    setup()

    const general = screen.getByRole('button', { name: 'General' })
    expect(general.getAttribute('aria-current')).toBe('page')

    await userEvent.click(screen.getByRole('button', { name: 'Agents' }))
    expect(
      screen.getByRole('button', { name: 'Agents' }).getAttribute('aria-current'),
    ).toBe('page')
    expect(general.getAttribute('aria-current')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Agents' })).toBeTruthy()
  })

  it('test_local_chats_section_is_gone', async () => {
    setup()

    for (const tab of ['General', 'Agents', 'Workspace', 'Models']) {
      await userEvent.click(screen.getByRole('button', { name: tab }))
      expect(screen.queryByRole('heading', { name: 'Local chats' })).toBeNull()
      expect(screen.queryByText('Lunch plans')).toBeNull()
    }
  })

  it('renders agent rows as full agent cards', async () => {
    setup({ agents: [{ ...agent, memory_key: 'assistant-key' }] })

    await userEvent.click(screen.getByRole('button', { name: 'Agents' }))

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

    await userEvent.click(screen.getByRole('button', { name: 'Agents' }))

    await userEvent.click(screen.getByRole('button', { name: /new agent/i }))
    expect(screen.getByRole('heading', { name: 'New agent' })).toBeTruthy()
    await userEvent.type(screen.getByLabelText(/name/i), 'Scout')
    await userEvent.type(screen.getByLabelText(/model/i), 'openai/gpt-4o-mini')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(props.onCreateAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Scout',
          model: 'openai/gpt-4o-mini',
        }),
      ),
    )
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /new agent/i })).toBeTruthy(),
    )

    await userEvent.click(
      screen.getByRole('button', { name: 'Edit agent Assistant' }),
    )
    expect(screen.getByRole('heading', { name: 'Edit agent' })).toBeTruthy()
    const prompt = screen.getByLabelText(/system prompt/i)
    await userEvent.clear(prompt)
    await userEvent.type(prompt, 'be terse')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(props.onUpdateAgent).toHaveBeenCalledWith(
        agent,
        expect.objectContaining({ system_prompt: 'be terse' }),
      ),
    )
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Edit agent Assistant' }),
      ).toBeTruthy(),
    )
  })

  it('returns from the inline editor with Cancel and Back', async () => {
    const props = setup()

    await userEvent.click(screen.getByRole('button', { name: 'Agents' }))
    await userEvent.click(screen.getByRole('button', { name: /new agent/i }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: /new agent/i })).toBeTruthy()
    expect(props.onCreateAgent).not.toHaveBeenCalled()

    await userEvent.click(
      screen.getByRole('button', { name: 'Edit agent Assistant' }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(
      screen.getByRole('button', { name: 'Edit agent Assistant' }),
    ).toBeTruthy()
    expect(props.onUpdateAgent).not.toHaveBeenCalled()
  })

  it('confirms list deletion and reports delete errors', async () => {
    const props = setup()
    vi.mocked(props.onDeleteAgent).mockRejectedValueOnce(
      new ApiError(409, 'Agent is in use by existing chats'),
    )
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})

    await userEvent.click(screen.getByRole('button', { name: 'Agents' }))
    await userEvent.click(
      screen.getByRole('button', { name: 'Delete agent Assistant' }),
    )

    await waitFor(() =>
      expect(alert).toHaveBeenCalledWith('Agent is in use by existing chats'),
    )
    expect(confirm).toHaveBeenCalledWith('Delete agent "Assistant"?')
    expect(props.onDeleteAgent).toHaveBeenCalledWith(agent)

    confirm.mockRestore()
    alert.mockRestore()
  })

  it('renders scrollable tabbed content', () => {
    setup()

    expect(
      screen.getByTestId('settings-content').className,
    ).toContain('overflow-y-auto')
  })

  it('test_appearance_section_reports_a_theme_choice', async () => {
    const props = setup()

    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeTruthy()
    await userEvent.click(screen.getByRole('radio', { name: /Dark — neutral/ }))

    expect(props.onThemeChange).toHaveBeenCalledWith('dark-neutral')
  })
})
