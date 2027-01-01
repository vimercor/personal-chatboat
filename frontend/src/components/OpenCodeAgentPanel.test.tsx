import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const askAgent: OpenCodeAgent = {
  name: 'ask-chat',
  description: 'Ask',
  mode: 'primary',
  hidden: true,
  model: 'openrouter/deepseek/deepseek-v4.1-flash-1017',
  variant: 'high',
  permissions: [{ action: 'read', resource: '*', effect: 'allow' }],
  steps: 15,
  system: 'You are ASK.',
}

vi.mock('../api/opencode', () => ({
  getOpenCodeAgents: vi.fn().mockResolvedValue({
    agents: [
      {
        name: 'ask-chat',
        description: 'Ask',
        mode: 'primary',
        hidden: true,
        model: 'openrouter/deepseek/deepseek-v4.1-flash-1017',
        variant: 'high',
        permissions: [{ action: 'read', resource: '*', effect: 'allow' }],
        steps: 15,
        system: 'You are ASK.',
      },
      {
        name: 'build-chat',
        description: 'Build',
        mode: 'primary',
        hidden: true,
        model: 'openrouter/deepseek/deepseek-v4.1-flash-1017',
        variant: 'low',
        permissions: [],
        steps: 30,
        system: 'You are BUILD.',
      },
    ],
  }),
  getOpenCodeModels: vi.fn().mockResolvedValue({
    models: [
      {
        id: 'openrouter/deepseek/deepseek-v4.1-flash-1017',
        name: 'DeepSeek V4.1 Flash 1017',
        providerID: 'openrouter',
        modelID: 'deepseek/deepseek-v4.1-flash-1017',
        status: 'active',
        variants: ['none', 'low', 'high', 'max'],
      },
      {
        id: 'openai/gpt-test',
        name: 'GPT Test',
        providerID: 'openai',
        modelID: 'gpt-test',
        status: 'active',
        variants: [],
      },
    ],
  }),
  updateOpenCodeAgent: vi.fn().mockImplementation((name, input) =>
    Promise.resolve({ name, ...input, mode: 'primary', hidden: true }),
  ),
  resetOpenCodeAgent: vi.fn().mockImplementation((name) =>
    Promise.resolve({
      name,
      description: 'Restored',
      mode: 'primary',
      hidden: true,
      model: 'openrouter/deepseek/deepseek-v4.1-flash-1017',
      variant: 'high',
      permissions: [],
      steps: 15,
      system: 'Restored prompt.',
    }),
  ),
}))

import { OpenCodeAgentPanel } from './OpenCodeAgentPanel'
import {
  getOpenCodeAgents,
  getOpenCodeModels,
  resetOpenCodeAgent,
  updateOpenCodeAgent,
} from '../api/opencode'
import type { OpenCodeAgent } from '../api/opencode'

beforeEach(() => {
  cleanup()
  vi.mocked(updateOpenCodeAgent).mockClear()
  vi.mocked(resetOpenCodeAgent).mockClear()
  vi.mocked(getOpenCodeAgents).mockClear()
  vi.mocked(getOpenCodeModels).mockClear()
})

describe('OpenCodeAgentPanel', () => {
  it('loads agents and models and lists them as cards', async () => {
    render(<OpenCodeAgentPanel />)

    const editAsk = await screen.findByRole('button', {
      name: 'Edit OpenCode agent ask-chat',
    })
    const row = editAsk.closest('li') as HTMLElement
    expect(row.className).toContain('list-row')
    expect(within(row).getByTestId('opencode-agent-avatar').textContent).toBe('A')
    expect(within(row).getByText('ask-chat')).toBeTruthy()
    const model = within(row).getByText(
      'openrouter/deepseek/deepseek-v4.1-flash-1017',
    )
    expect(model.className).toContain('font-mono')
    expect(
      within(row).getByTestId('opencode-agent-provider-pill').textContent,
    ).toBe('openrouter')
    expect(within(row).getByText('Ask')).toBeTruthy()
    expect(within(row).getByText(/steps 15/)).toBeTruthy()
    expect(within(row).getByText(/variant high/)).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Edit OpenCode agent build-chat' }),
    ).toBeTruthy()
    expect(getOpenCodeAgents).toHaveBeenCalled()
    expect(getOpenCodeModels).toHaveBeenCalled()
  })

  it('omits the provider pill when the model has no slash', async () => {
    vi.mocked(getOpenCodeAgents).mockResolvedValueOnce({
      agents: [{ ...askAgent, model: 'gpt-4o' }],
    })
    render(<OpenCodeAgentPanel />)

    const edit = await screen.findByRole('button', {
      name: 'Edit OpenCode agent ask-chat',
    })
    const row = edit.closest('li') as HTMLElement
    expect(within(row).queryByTestId('opencode-agent-provider-pill')).toBeNull()
    expect(within(row).getByText('gpt-4o')).toBeTruthy()
  })

  it('shows the empty list message when there are no agents', async () => {
    vi.mocked(getOpenCodeAgents).mockResolvedValueOnce({ agents: [] })
    render(<OpenCodeAgentPanel />)

    expect(
      await screen.findByText(
        'No OpenCode agents yet. Run the seed script to create them.',
      ),
    ).toBeTruthy()
  })

  it('shows the load error when loading agents fails', async () => {
    vi.mocked(getOpenCodeAgents).mockRejectedValueOnce(new Error('offline'))
    render(<OpenCodeAgentPanel />)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('offline')
  })

  it('opens the inline editor with the current values', async () => {
    render(<OpenCodeAgentPanel />)

    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Edit OpenCode agent ask-chat',
      }),
    )

    expect(screen.queryByLabelText('OpenCode agent to edit')).toBeNull()
    expect((screen.getByLabelText('Agent description') as HTMLInputElement).value).toBe('Ask')
    expect((screen.getByLabelText('Agent model') as HTMLSelectElement).value).toBe(
      'openrouter/deepseek/deepseek-v4.1-flash-1017',
    )
    expect((screen.getByLabelText('Agent variant') as HTMLSelectElement).value).toBe('high')
    expect((screen.getByLabelText('Agent steps') as HTMLInputElement).value).toBe('15')
    expect(
      (screen.getByLabelText('Agent system prompt') as HTMLTextAreaElement).value,
    ).toBe('You are ASK.')
    expect((screen.getByLabelText('Rule 1 action') as HTMLInputElement).value).toBe('read')
    expect((screen.getByLabelText('Rule 1 resource') as HTMLInputElement).value).toBe('*')
    expect((screen.getByLabelText('Rule 1 effect') as HTMLSelectElement).value).toBe('allow')
  })

  it('offers the selected model variants and disables variant when none exist', async () => {
    render(<OpenCodeAgentPanel />)
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Edit OpenCode agent ask-chat',
      }),
    )

    const variant = screen.getByLabelText('Agent variant') as HTMLSelectElement
    expect(variant.value).toBe('high')
    const options = Array.from(variant.options).map((option) => option.value)
    expect(options).toEqual(['', 'none', 'low', 'high', 'max'])

    await userEvent.selectOptions(screen.getByLabelText('Agent model'), 'openai/gpt-test')

    await waitFor(() => expect(variant.disabled).toBe(true))
    expect(variant.value).toBe('')
  })

  it('keeps the current model as an option when it is unknown', async () => {
    vi.mocked(getOpenCodeAgents).mockResolvedValueOnce({
      agents: [{ ...askAgent, model: 'mystery/model-x', variant: null }],
    })
    render(<OpenCodeAgentPanel />)

    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Edit OpenCode agent ask-chat',
      }),
    )

    const model = screen.getByLabelText('Agent model') as HTMLSelectElement
    expect(model.value).toBe('mystery/model-x')
    expect(Array.from(model.options).map((option) => option.value)).toContain(
      'mystery/model-x',
    )
  })

  it('saves edited fields, sends the payload, and updates the list card', async () => {
    render(<OpenCodeAgentPanel />)
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Edit OpenCode agent ask-chat',
      }),
    )

    const prompt = (await screen.findByLabelText('Agent system prompt')) as HTMLTextAreaElement
    expect(prompt.value).toBe('You are ASK.')

    const description = screen.getByLabelText('Agent description') as HTMLInputElement
    await userEvent.clear(description)
    await userEvent.type(description, 'Ask updated')
    await userEvent.clear(prompt)
    await userEvent.type(prompt, 'New prompt.')
    await userEvent.selectOptions(screen.getByLabelText('Agent model'), 'openai/gpt-test')
    const steps = screen.getByLabelText('Agent steps') as HTMLInputElement
    await userEvent.clear(steps)
    await userEvent.type(steps, '20')
    await userEvent.click(screen.getByRole('button', { name: /save agent/i }))

    await waitFor(() =>
      expect(updateOpenCodeAgent).toHaveBeenCalledWith('ask-chat', {
        description: 'Ask updated',
        system: 'New prompt.',
        model: 'openai/gpt-test',
        variant: null,
        permissions: [{ action: 'read', resource: '*', effect: 'allow' }],
        steps: 20,
      }),
    )
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy())

    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    const edit = screen.getByRole('button', { name: 'Edit OpenCode agent ask-chat' })
    const row = edit.closest('li') as HTMLElement
    expect(within(row).getByText('Ask updated')).toBeTruthy()
    expect(within(row).getByText('openai/gpt-test')).toBeTruthy()
    expect(within(row).getByTestId('opencode-agent-provider-pill').textContent).toBe('openai')
    expect(within(row).getByText(/steps 20/)).toBeTruthy()
  })

  it('adds, updates, and removes permission rules', async () => {
    render(<OpenCodeAgentPanel />)
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Edit OpenCode agent ask-chat',
      }),
    )

    const action = screen.getByLabelText('Rule 1 action') as HTMLInputElement
    await userEvent.clear(action)
    await userEvent.type(action, 'write')
    const resource = screen.getByLabelText('Rule 1 resource') as HTMLInputElement
    await userEvent.clear(resource)
    await userEvent.type(resource, 'src/**')
    await userEvent.selectOptions(screen.getByLabelText('Rule 1 effect'), 'deny')

    await userEvent.click(screen.getByRole('button', { name: '+ Add rule' }))
    expect((screen.getByLabelText('Rule 2 action') as HTMLInputElement).value).toBe('*')
    expect((screen.getByLabelText('Rule 2 resource') as HTMLInputElement).value).toBe('*')
    expect((screen.getByLabelText('Rule 2 effect') as HTMLSelectElement).value).toBe('allow')

    const resource2 = screen.getByLabelText('Rule 2 resource') as HTMLInputElement
    await userEvent.clear(resource2)
    await userEvent.type(resource2, 'docs/**')

    await userEvent.click(screen.getByRole('button', { name: 'Remove rule 1' }))
    expect(screen.queryByLabelText('Rule 2 action')).toBeNull()
    expect((screen.getByLabelText('Rule 1 action') as HTMLInputElement).value).toBe('*')
    expect((screen.getByLabelText('Rule 1 resource') as HTMLInputElement).value).toBe('docs/**')
    expect((screen.getByLabelText('Rule 1 effect') as HTMLSelectElement).value).toBe('allow')

    await userEvent.click(screen.getByRole('button', { name: /save agent/i }))
    await waitFor(() =>
      expect(updateOpenCodeAgent).toHaveBeenCalledWith(
        'ask-chat',
        expect.objectContaining({
          permissions: [{ action: '*', resource: 'docs/**', effect: 'allow' }],
        }),
      ),
    )
  })

  it('resets an agent from its source after confirmation', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<OpenCodeAgentPanel />)
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Edit OpenCode agent ask-chat',
      }),
    )

    await userEvent.click(screen.getByRole('button', { name: /reset from source/i }))

    await waitFor(() => expect(resetOpenCodeAgent).toHaveBeenCalledWith('ask-chat'))
    expect(confirm).toHaveBeenCalledWith(
      'Reset ask-chat from its OpenCode source agent?',
    )
    await waitFor(() =>
      expect((screen.getByLabelText('Agent system prompt') as HTMLTextAreaElement).value).toBe(
        'Restored prompt.',
      ),
    )
    expect(
      screen.getByText('Reset from source', { selector: 'span' }),
    ).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    const edit = screen.getByRole('button', { name: 'Edit OpenCode agent ask-chat' })
    const row = edit.closest('li') as HTMLElement
    expect(within(row).getByText('Restored')).toBeTruthy()
    confirm.mockRestore()
  })

  it('does not reset when confirmation is cancelled', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<OpenCodeAgentPanel />)
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Edit OpenCode agent ask-chat',
      }),
    )

    await userEvent.click(screen.getByRole('button', { name: /reset from source/i }))

    expect(resetOpenCodeAgent).not.toHaveBeenCalled()
    confirm.mockRestore()
  })

  it('returns to the list with Back without saving and discards edits', async () => {
    render(<OpenCodeAgentPanel />)
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Edit OpenCode agent ask-chat',
      }),
    )

    const prompt = screen.getByLabelText('Agent system prompt') as HTMLTextAreaElement
    await userEvent.clear(prompt)
    await userEvent.type(prompt, 'Discard me.')
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))

    expect(updateOpenCodeAgent).not.toHaveBeenCalled()
    expect(
      screen.getByRole('button', { name: 'Edit OpenCode agent ask-chat' }),
    ).toBeTruthy()

    await userEvent.click(
      screen.getByRole('button', { name: 'Edit OpenCode agent ask-chat' }),
    )
    expect(
      (screen.getByLabelText('Agent system prompt') as HTMLTextAreaElement).value,
    ).toBe('You are ASK.')
  })

  it('shows the save error inline and keeps the editor open', async () => {
    vi.mocked(updateOpenCodeAgent).mockRejectedValueOnce(new Error('disk full'))
    render(<OpenCodeAgentPanel />)
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Edit OpenCode agent ask-chat',
      }),
    )

    await userEvent.click(screen.getByRole('button', { name: /save agent/i }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('disk full')
    expect(screen.getByLabelText('Agent system prompt')).toBeTruthy()
  })

  it('disables actions while saving', async () => {
    let resolveSave!: (agent: OpenCodeAgent) => void
    vi.mocked(updateOpenCodeAgent).mockImplementationOnce(
      () =>
        new Promise<OpenCodeAgent>((resolve) => {
          resolveSave = resolve
        }),
    )
    render(<OpenCodeAgentPanel />)
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Edit OpenCode agent ask-chat',
      }),
    )

    await userEvent.click(screen.getByRole('button', { name: /save agent/i }))

    await waitFor(() => {
      expect(
        (screen.getByRole('button', { name: /saving…/i }) as HTMLButtonElement).disabled,
      ).toBe(true)
    })
    expect(
      (screen.getByRole('button', { name: /reset from source/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)

    await act(async () => {
      resolveSave({
        ...askAgent,
        permissions: [...askAgent.permissions],
      })
    })
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy())
  })
})
