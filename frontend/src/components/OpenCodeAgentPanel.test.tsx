import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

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
import { resetOpenCodeAgent, updateOpenCodeAgent } from '../api/opencode'

beforeEach(() => {
  cleanup()
  vi.mocked(updateOpenCodeAgent).mockClear()
  vi.mocked(resetOpenCodeAgent).mockClear()
})

describe('OpenCodeAgentPanel', () => {
  it('loads the first agent and switches the edited agent', async () => {
    render(<OpenCodeAgentPanel />)

    const prompt = (await screen.findByLabelText('Agent system prompt')) as HTMLTextAreaElement
    await waitFor(() => expect(prompt.value).toBe('You are ASK.'))

    await userEvent.selectOptions(screen.getByLabelText('OpenCode agent to edit'), 'build-chat')

    await waitFor(() => expect(prompt.value).toBe('You are BUILD.'))
  })

  it('offers the selected model variants', async () => {
    render(<OpenCodeAgentPanel />)

    const variant = (await screen.findByLabelText('Agent variant')) as HTMLSelectElement
    await waitFor(() => expect(variant.value).toBe('high'))

    const options = Array.from(variant.options).map((option) => option.value)
    expect(options).toEqual(['', 'none', 'low', 'high', 'max'])
  })

  it('saves edited prompt, model, variant, and steps', async () => {
    render(<OpenCodeAgentPanel />)

    const prompt = (await screen.findByLabelText('Agent system prompt')) as HTMLTextAreaElement
    await waitFor(() => expect(prompt.value).toBe('You are ASK.'))

    await userEvent.clear(prompt)
    await userEvent.type(prompt, 'New prompt.')
    await userEvent.selectOptions(screen.getByLabelText('Agent model'), 'openai/gpt-test')
    await userEvent.click(screen.getByRole('button', { name: /save agent/i }))

    await waitFor(() =>
      expect(updateOpenCodeAgent).toHaveBeenCalledWith('ask-chat', {
        description: 'Ask',
        system: 'New prompt.',
        model: 'openai/gpt-test',
        variant: null,
        permissions: [{ action: 'read', resource: '*', effect: 'allow' }],
        steps: 15,
      }),
    )
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy())
  })

  it('resets an agent from its source after confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<OpenCodeAgentPanel />)
    await screen.findByLabelText('Agent system prompt')

    await userEvent.click(screen.getByRole('button', { name: /reset from source/i }))

    await waitFor(() => expect(resetOpenCodeAgent).toHaveBeenCalledWith('ask-chat'))
    await waitFor(() =>
      expect((screen.getByLabelText('Agent system prompt') as HTMLTextAreaElement).value).toBe(
        'Restored prompt.',
      ),
    )
  })
})
