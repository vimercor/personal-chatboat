import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { OpenCodeControls } from './ChatView'

vi.mock('../api/opencode', () => ({
  getOpenCodeModels: vi.fn().mockResolvedValue({
    models: [
      {
        id: 'openai/gpt-test',
        name: 'GPT Test',
        providerID: 'openai',
        modelID: 'gpt-test',
        status: 'active',
        variants: ['low', 'high'],
        contextWindow: 128000,
      },
      {
        id: 'anthropic/claude-test',
        name: 'Claude Test',
        providerID: 'anthropic',
        modelID: 'claude-test',
        status: 'active',
        variants: ['low', 'high'],
        contextWindow: 64000,
      },
    ],
  }),
  getOpenCodeConfig: vi.fn().mockResolvedValue({
    workspace: '/tmp',
    agents: ['ask-chat', 'build-chat'],
    default_agent: 'ask-chat',
  }),
  getOpenCodeSession: vi.fn().mockResolvedValue({
    thread_id: 9,
    agent: 'ask-chat',
    workspace: '/tmp',
    model: 'openai/gpt-test#high',
  }),
  switchOpenCodeAgent: vi.fn().mockResolvedValue(undefined),
  switchOpenCodeModel: vi.fn().mockResolvedValue(undefined),
}))

import {
  getOpenCodeModels,
  getOpenCodeSession,
  switchOpenCodeAgent,
  switchOpenCodeModel,
} from '../api/opencode'

function setup(overrides: Partial<Parameters<typeof OpenCodeControls>[0]> = {}) {
  const props = {
    threadId: 9,
    disabled: false,
    ...overrides,
  }
  render(<OpenCodeControls {...props} />)
  return props
}

async function openMenu(label: string) {
  const trigger = (await screen.findByRole('button', { name: label })) as HTMLButtonElement
  await userEvent.click(trigger)
  return { trigger, menu: screen.getByRole('listbox') }
}

beforeEach(() => {
  cleanup()
  localStorage.clear()
  vi.mocked(getOpenCodeSession).mockClear()
  vi.mocked(switchOpenCodeAgent).mockClear()
  vi.mocked(switchOpenCodeModel).mockClear()
})

describe('OpenCodeControls', () => {
  it('test_shows_current_agent_and_switches_it', async () => {
    setup()

    const agent = (await screen.findByRole('button', {
      name: 'OpenCode agent',
    })) as HTMLButtonElement
    await waitFor(() => expect(agent.textContent).toContain('ask-chat'))
    expect(agent.getAttribute('aria-haspopup')).toBe('listbox')
    expect(agent.getAttribute('aria-expanded')).toBe('false')

    await userEvent.click(agent)
    expect(agent.getAttribute('aria-expanded')).toBe('true')
    await userEvent.click(screen.getByRole('option', { name: 'build-chat' }))

    await waitFor(() => expect(switchOpenCodeAgent).toHaveBeenCalledWith(9, 'build-chat'))
    await waitFor(() => expect(agent.textContent).toContain('build-chat'))
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('test_model_picker_groups_models_by_provider_and_switches_the_session_model', async () => {
    setup()

    const { trigger } = await openMenu('OpenCode model')
    await waitFor(() => expect(trigger.textContent).toContain('GPT Test'))
    expect(screen.getByRole('heading', { name: 'Openai' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Anthropic' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'GPT Test' }).getAttribute('aria-selected')).toBe(
      'true',
    )

    await userEvent.click(screen.getByRole('option', { name: 'Claude Test' }))

    await waitFor(() =>
      expect(switchOpenCodeModel).toHaveBeenCalledWith(9, 'anthropic/claude-test'),
    )
    await waitFor(() => expect(trigger.textContent).toContain('Claude Test'))
  })

  it('pins favorite models in a Favorites group and toggling the star keeps the menu open without switching', async () => {
    setup()
    const { menu } = await openMenu('OpenCode model')
    await userEvent.click(within(menu).getByLabelText('Favorite Claude Test'))
    expect(screen.getByRole('listbox')).toBeTruthy()
    expect(switchOpenCodeModel).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Favorites' })).toBeTruthy()
    expect(screen.getAllByRole('option', { name: 'Claude Test' })).toHaveLength(2)
    await userEvent.click(screen.getAllByLabelText('Unfavorite Claude Test')[0])
    expect(screen.queryByRole('heading', { name: 'Favorites' })).toBeNull()
  })

  it('filters models by name and ignores unknown stored favorites', async () => {
    localStorage.setItem(
      'chatbot.favoriteModels',
      JSON.stringify(['anthropic/claude-test', 'rogue/missing']),
    )
    setup()
    await openMenu('OpenCode model')
    expect(screen.queryByText('rogue/missing')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Favorites' })).toBeTruthy()
    await userEvent.type(screen.getByLabelText('Filter models'), 'claude')
    expect(screen.queryByRole('heading', { name: 'Favorites' })).toBeNull()
    expect(screen.getByRole('option', { name: 'Claude Test' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'GPT Test' })).toBeNull()
    await userEvent.clear(screen.getByLabelText('Filter models'))
    await userEvent.type(screen.getByLabelText('Filter models'), 'zzz')
    expect(screen.getByText('No models match')).toBeTruthy()
  })

  it('treats whitespace-only model filters like the unfiltered list', async () => {
    localStorage.setItem(
      'chatbot.favoriteModels',
      JSON.stringify(['anthropic/claude-test']),
    )
    setup()
    await openMenu('OpenCode model')
    expect(screen.getByRole('heading', { name: 'Favorites' })).toBeTruthy()
    await userEvent.type(screen.getByLabelText('Filter models'), '   ')
    expect(screen.getByRole('heading', { name: 'Favorites' })).toBeTruthy()
    expect(screen.getAllByRole('option', { name: 'Claude Test' })).toHaveLength(2)
  })

  it('treats the OpenCode default variant as Default in the effort control', async () => {
    vi.mocked(getOpenCodeSession).mockResolvedValueOnce({
      thread_id: 9,
      agent: 'ask-chat',
      workspace: '/tmp',
      model: 'openai/gpt-test#default',
    })
    setup()
    const effort = await screen.findByRole('group', { name: 'Reasoning effort' })
    await waitFor(() =>
      expect(
        within(effort).getByRole('button', { name: 'Default' }).getAttribute('aria-pressed'),
      ).toBe('true'),
    )
  })

  it('shows Default when the session has no model', async () => {
    vi.mocked(getOpenCodeSession).mockResolvedValueOnce({
      thread_id: 9,
      agent: 'ask-chat',
      workspace: '/tmp',
      model: null,
    })
    setup()

    const model = await screen.findByRole('button', { name: 'OpenCode model' })
    await waitFor(() => expect(model.textContent).toContain('Default'))
  })

  it('test_agent_switch_error_is_shown_and_value_restored', async () => {
    vi.mocked(switchOpenCodeAgent).mockRejectedValueOnce(new Error('agent locked'))
    setup()

    const agent = (await screen.findByRole('button', {
      name: 'OpenCode agent',
    })) as HTMLButtonElement
    await waitFor(() => expect(agent.textContent).toContain('ask-chat'))

    const { trigger } = await openMenu('OpenCode agent')
    await userEvent.click(screen.getByRole('option', { name: 'build-chat' }))

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText('agent locked')).toBeTruthy()
    await waitFor(() => expect(trigger.textContent).toContain('ask-chat'))
    // Session fetch still happened once for the initial state.
    expect(getOpenCodeSession).toHaveBeenCalledWith(9)
  })

  it('restores the previous model and shows the error when a model switch fails', async () => {
    vi.mocked(switchOpenCodeModel).mockRejectedValueOnce(new Error('model locked'))
    setup()

    const model = (await screen.findByRole('button', {
      name: 'OpenCode model',
    })) as HTMLButtonElement
    await waitFor(() => expect(model.textContent).toContain('GPT Test'))

    const { trigger } = await openMenu('OpenCode model')
    await userEvent.click(screen.getByRole('option', { name: 'Claude Test' }))

    expect(await screen.findByText('model locked')).toBeTruthy()
    await waitFor(() => expect(trigger.textContent).toContain('GPT Test'))
  })

  it('reports the live agent on load and after a successful switch', async () => {
    const props = setup({ onAgentChange: vi.fn() })
    const onAgentChange = props.onAgentChange as ReturnType<typeof vi.fn>

    const agent = await screen.findByRole('button', { name: 'OpenCode agent' })
    await waitFor(() => expect(agent.textContent).toContain('ask-chat'))
    await waitFor(() => expect(onAgentChange).toHaveBeenCalledWith('ask-chat'))

    const { trigger } = await openMenu('OpenCode agent')
    await userEvent.click(screen.getByRole('option', { name: 'build-chat' }))

    await waitFor(() => expect(onAgentChange).toHaveBeenLastCalledWith('build-chat'))
    await waitFor(() => expect(trigger.textContent).toContain('build-chat'))
  })

  it('does not report the agent when a switch fails', async () => {
    vi.mocked(switchOpenCodeAgent).mockRejectedValueOnce(new Error('agent locked'))
    const props = setup({ onAgentChange: vi.fn() })
    const onAgentChange = props.onAgentChange as ReturnType<typeof vi.fn>

    const agent = await screen.findByRole('button', { name: 'OpenCode agent' })
    await waitFor(() => expect(agent.textContent).toContain('ask-chat'))
    onAgentChange.mockClear()

    const { trigger } = await openMenu('OpenCode agent')
    await userEvent.click(screen.getByRole('option', { name: 'build-chat' }))

    expect(await screen.findByText('agent locked')).toBeTruthy()
    expect(onAgentChange).not.toHaveBeenCalledWith('build-chat')
    await waitFor(() => expect(trigger.textContent).toContain('ask-chat'))
  })

  it('reports the model context window on load and after model and agent switches', async () => {
    vi.mocked(getOpenCodeSession)
      .mockResolvedValueOnce({
        thread_id: 9,
        agent: 'ask-chat',
        workspace: '/tmp',
        model: 'openai/gpt-test#high',
      })
      .mockResolvedValueOnce({
        thread_id: 9,
        agent: 'build-chat',
        workspace: '/tmp',
        model: 'anthropic/claude-test#low',
      })
    const props = setup({ onModelWindowChange: vi.fn() })
    const onModelWindowChange = props.onModelWindowChange as ReturnType<typeof vi.fn>

    await waitFor(() => expect(onModelWindowChange).toHaveBeenCalledWith(128000))
    onModelWindowChange.mockClear()

    const { trigger: modelTrigger } = await openMenu('OpenCode model')
    await userEvent.click(screen.getByRole('option', { name: 'Claude Test' }))
    await waitFor(() => expect(onModelWindowChange).toHaveBeenLastCalledWith(64000))
    await waitFor(() => expect(modelTrigger.textContent).toContain('Claude Test'))
    onModelWindowChange.mockClear()

    const { trigger: agentTrigger } = await openMenu('OpenCode agent')
    await userEvent.click(screen.getByRole('option', { name: 'build-chat' }))
    // Agent switch syncs the session model to claude-test and reports its window.
    await waitFor(() => expect(onModelWindowChange).toHaveBeenLastCalledWith(64000))
    await waitFor(() => expect(agentTrigger.textContent).toContain('build-chat'))
  })

  it('reports a null window when the model has no known context window', async () => {
    vi.mocked(getOpenCodeSession).mockResolvedValueOnce({
      thread_id: 9,
      agent: 'ask-chat',
      workspace: '/tmp',
      model: 'unknown/model',
    })
    const props = setup({ onModelWindowChange: vi.fn() })
    const onModelWindowChange = props.onModelWindowChange as ReturnType<typeof vi.fn>

    await waitFor(() => expect(onModelWindowChange).toHaveBeenCalledWith(null))
  })

  it('syncs the variant after an agent switch', async () => {
    vi.mocked(getOpenCodeSession)
      .mockResolvedValueOnce({
        thread_id: 9,
        agent: 'ask-chat',
        workspace: '/tmp',
        model: 'openai/gpt-test#high',
      })
      .mockResolvedValueOnce({
        thread_id: 9,
        agent: 'build-chat',
        workspace: '/tmp',
        model: 'openai/gpt-test#low',
      })
    setup()
    const agent = await screen.findByRole('button', { name: 'OpenCode agent' })
    await waitFor(() => expect(agent.textContent).toContain('ask-chat'))
    const { trigger } = await openMenu('OpenCode agent')
    await userEvent.click(screen.getByRole('option', { name: 'build-chat' }))
    await waitFor(() => expect(trigger.textContent).toContain('build-chat'))
    const effort = await screen.findByRole('group', { name: 'Reasoning effort' })
    await waitFor(() =>
      expect(within(effort).getByRole('button', { name: 'low' }).getAttribute('aria-pressed')).toBe(
        'true',
      ),
    )
  })

  it('shows reasoning effort as a separate control and switches the variant', async () => {
    setup()
    const trigger = await screen.findByRole('button', { name: 'OpenCode model' })
    await waitFor(() => expect(trigger.textContent).toContain('GPT Test'))
    const effort = await screen.findByRole('group', { name: 'Reasoning effort' })
    expect(
      within(effort).getByRole('button', { name: 'high' }).getAttribute('aria-pressed'),
    ).toBe('true')
    expect(
      within(effort).getByRole('button', { name: 'Default' }).getAttribute('aria-pressed'),
    ).toBe('false')

    // Effort is no longer inside the model menu.
    await userEvent.click(trigger)
    expect(screen.queryByRole('heading', { name: /Effort/ })).toBeNull()
    expect(screen.queryByRole('option', { name: 'high' })).toBeNull()
    await userEvent.keyboard('{Escape}')

    await userEvent.click(within(effort).getByRole('button', { name: 'low' }))
    await waitFor(() =>
      expect(switchOpenCodeModel).toHaveBeenCalledWith(9, 'openai/gpt-test#low'),
    )
    await waitFor(() =>
      expect(within(effort).getByRole('button', { name: 'low' }).getAttribute('aria-pressed')).toBe(
        'true',
      ),
    )
    expect(screen.queryByRole('button', { name: 'OpenCode variant' })).toBeNull()
    await waitFor(() => expect(trigger.textContent).toContain('GPT Test'))
  })

  it('resets the effort to Default when Default is selected', async () => {
    setup()
    const effort = await screen.findByRole('group', { name: 'Reasoning effort' })
    await waitFor(() =>
      expect(
        within(effort).getByRole('button', { name: 'high' }).getAttribute('aria-pressed'),
      ).toBe('true'),
    )
    await userEvent.click(within(effort).getByRole('button', { name: 'Default' }))
    await waitFor(() =>
      expect(switchOpenCodeModel).toHaveBeenCalledWith(9, 'openai/gpt-test'),
    )
    await waitFor(() =>
      expect(
        within(effort).getByRole('button', { name: 'Default' }).getAttribute('aria-pressed'),
      ).toBe('true'),
    )
  })

  it('hides the reasoning effort control when the selected model has no variants', async () => {
    vi.mocked(getOpenCodeModels).mockResolvedValueOnce({
      models: [
        {
          id: 'openai/plain',
          name: 'Plain Model',
          providerID: 'openai',
          modelID: 'plain',
          status: 'active',
          variants: [],
          contextWindow: 32000,
        },
      ],
    })
    vi.mocked(getOpenCodeSession).mockResolvedValueOnce({
      thread_id: 9,
      agent: 'ask-chat',
      workspace: '/tmp',
      model: 'openai/plain',
    })
    setup()
    const model = await screen.findByRole('button', { name: 'OpenCode model' })
    await waitFor(() => expect(model.textContent).toContain('Plain Model'))
    expect(screen.queryByRole('group', { name: 'Reasoning effort' })).toBeNull()
  })

  it('closes an open menu on Escape and on an outside click without switching', async () => {
    setup()

    const agent = await screen.findByRole('button', { name: 'OpenCode agent' })
    await waitFor(() => expect(agent.textContent).toContain('ask-chat'))
    await userEvent.click(agent)
    expect(screen.getByRole('listbox')).toBeTruthy()

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(agent.getAttribute('aria-expanded')).toBe('false')
    expect(switchOpenCodeAgent).not.toHaveBeenCalled()

    await userEvent.click(agent)
    expect(screen.getByRole('listbox')).toBeTruthy()
    await userEvent.click(document.body)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(switchOpenCodeAgent).not.toHaveBeenCalled()
  })

  it('disables every pill trigger and effort level while disabled', async () => {
    setup({ disabled: true })

    const agent = (await screen.findByRole('button', {
      name: 'OpenCode agent',
    })) as HTMLButtonElement
    const model = (await screen.findByRole('button', {
      name: 'OpenCode model',
    })) as HTMLButtonElement

    expect(agent.disabled).toBe(true)
    expect(model.disabled).toBe(true)
    const effort = await screen.findByRole('group', { name: 'Reasoning effort' })
    for (const button of within(effort).getAllByRole('button')) {
      expect((button as HTMLButtonElement).disabled).toBe(true)
    }
    expect(screen.queryByRole('button', { name: 'OpenCode variant' })).toBeNull()
  })

  it('offers agent and model pills plus a separate reasoning effort control', async () => {
    setup()

    await screen.findByRole('button', { name: 'OpenCode agent' })
    await screen.findByRole('button', { name: 'OpenCode model' })
    const effort = await screen.findByRole('group', { name: 'Reasoning effort' })
    expect(within(effort).getByRole('button', { name: 'high' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'OpenCode variant' })).toBeNull()

    // The command/skill selects were removed; their coverage moves to the
    // composer slash-menu tests in Task 5.
    expect(screen.queryByLabelText('Run OpenCode command')).toBeNull()
    expect(screen.queryByLabelText('Use OpenCode skill')).toBeNull()
  })
})

describe('OpenCodeControls rollback', () => {
  it('restores the previous effort when the switch fails', async () => {
    vi.mocked(switchOpenCodeModel).mockRejectedValueOnce(new Error('model locked'))
    setup()

    const effort = await screen.findByRole('group', { name: 'Reasoning effort' })
    await waitFor(() =>
      expect(
        within(effort).getByRole('button', { name: 'high' }).getAttribute('aria-pressed'),
      ).toBe('true'),
    )
    await userEvent.click(within(effort).getByRole('button', { name: 'low' }))

    expect(await screen.findByText('model locked')).toBeTruthy()
    await waitFor(() =>
      expect(
        within(effort).getByRole('button', { name: 'high' }).getAttribute('aria-pressed'),
      ).toBe('true'),
    )
  })
})
