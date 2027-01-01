import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SettingsModal } from './SettingsModal'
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

function setup(
  overrides: Partial<Parameters<typeof SettingsModal>[0]> = {},
) {
  const props: Parameters<typeof SettingsModal>[0] = {
    onClose: vi.fn(),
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
    fontSize: 'comfortable' as const,
    onFontSizeChange: vi.fn(),
    ...overrides,
  }
  render(<SettingsModal {...props} />)
  return props
}

beforeEach(cleanup)

describe('SettingsModal', () => {
  it('renders an accessible dialog with a sized panel and scrollable content', () => {
    setup()

    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.className).toContain('max-w-[960px]')
    expect(dialog.className).toContain('h-[80vh]')
    expect(
      within(dialog).getByTestId('settings-content').className,
    ).toContain('overflow-y-auto')
  })

  it('closes from the close button', async () => {
    const props = setup()

    await userEvent.click(
      screen.getByRole('button', { name: /close settings/i }),
    )
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('closes on Escape', () => {
    const props = setup()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('closes on backdrop click but not on clicks inside the dialog', async () => {
    const props = setup()
    const dialog = screen.getByRole('dialog', { name: 'Settings' })

    await userEvent.click(dialog)
    expect(props.onClose).not.toHaveBeenCalled()

    await userEvent.click(dialog.parentElement as HTMLElement)
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('traps focus inside the dialog', () => {
    setup()
    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    expect(dialog.contains(document.activeElement)).toBe(true)

    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    )
    const first = focusables[0]
    const last = focusables[focusables.length - 1]

    last.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(first)

    first.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
  })

  it('switches tabs and renders their sections', async () => {
    setup()

    expect(
      screen.getByRole('button', { name: 'General' }).getAttribute('aria-current'),
    ).toBe('page')
    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeTruthy()
    expect(screen.getByTestId('provider-settings')).toBeTruthy()
    expect(screen.queryByTestId('opencode-agent-panel')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Agents' }))
    expect(
      screen.getByRole('button', { name: 'Agents' }).getAttribute('aria-current'),
    ).toBe('page')
    expect(
      screen.getByRole('button', { name: 'General' }).getAttribute('aria-current'),
    ).toBeNull()
    expect(screen.getByRole('heading', { name: 'Agents' })).toBeTruthy()
    expect(screen.getByText('Assistant')).toBeTruthy()
    expect(screen.getByTestId('opencode-agent-panel')).toBeTruthy()
    expect(screen.queryByTestId('provider-settings')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Workspace' }))
    expect(screen.getByText('/home/vito/.opencode-workspace')).toBeTruthy()
    expect(screen.getByText('/home/vito')).toBeTruthy()
    expect(screen.getByTestId('workspace-roots-settings')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Models' }))
    expect(screen.getByTestId('enhance-settings')).toBeTruthy()
    expect(screen.getByTestId('compaction-model-settings')).toBeTruthy()
    expect(screen.getByTestId('suggestions-model-settings')).toBeTruthy()
    expect(
      screen.getByRole('heading', { name: 'Follow-up suggestions' }),
    ).toBeTruthy()
  })

  it('creates an agent inline without opening a nested dialog', async () => {
    const props = setup()

    await userEvent.click(screen.getByRole('button', { name: 'Agents' }))
    await userEvent.click(screen.getByRole('button', { name: /new agent/i }))

    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('heading', { name: 'New agent' })).toBeTruthy()

    await userEvent.type(screen.getByLabelText(/name/i), 'Scout')
    await userEvent.type(screen.getByLabelText(/model/i), 'openai/gpt-4o-mini')
    await userEvent.type(screen.getByLabelText(/system prompt/i), 'explore')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(props.onCreateAgent).toHaveBeenCalledWith({
        name: 'Scout',
        system_prompt: 'explore',
        model: 'openai/gpt-4o-mini',
        temperature: 0.7,
      }),
    )
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /new agent/i })).toBeTruthy(),
    )
    expect(props.onUpdateAgent).not.toHaveBeenCalled()
  })

  it('edits an agent inline and calls onUpdateAgent', async () => {
    const props = setup()

    await userEvent.click(screen.getByRole('button', { name: 'Agents' }))
    await userEvent.click(
      screen.getByRole('button', { name: 'Edit agent Assistant' }),
    )

    expect(screen.getByRole('heading', { name: 'Edit agent' })).toBeTruthy()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    const prompt = screen.getByLabelText(/system prompt/i) as HTMLTextAreaElement
    expect(prompt.value).toBe('be helpful')
    await userEvent.clear(prompt)
    await userEvent.type(prompt, 'be terse')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(props.onUpdateAgent).toHaveBeenCalledWith(agent, {
        name: 'Assistant',
        system_prompt: 'be terse',
        model: 'openai/gpt-4o-mini',
        temperature: 0.7,
      }),
    )
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /new agent/i })).toBeTruthy(),
    )
  })

  it('deletes an edited agent inline and shows delete errors without closing', async () => {
    const props = setup()
    vi.mocked(props.onDeleteAgent).mockRejectedValueOnce(
      new ApiError(409, 'Agent is in use by existing threads'),
    )

    await userEvent.click(screen.getByRole('button', { name: 'Agents' }))
    await userEvent.click(
      screen.getByRole('button', { name: 'Edit agent Assistant' }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))

    expect(
      await screen.findByText('Agent is in use by existing threads'),
    ).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Edit agent' })).toBeTruthy()
    expect(props.onDeleteAgent).toHaveBeenCalledWith(agent)

    vi.mocked(props.onDeleteAgent).mockResolvedValueOnce(undefined)
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /new agent/i })).toBeTruthy(),
    )
  })

  it('returns to the agent list with Cancel and Back', async () => {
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
})
