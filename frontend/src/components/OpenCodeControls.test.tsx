import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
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
      },
    ],
  }),
  getOpenCodeCommands: vi.fn().mockResolvedValue({
    commands: [{ name: 'init', description: 'Initialize' }],
  }),
  getOpenCodeSkills: vi.fn().mockResolvedValue({
    skills: [{ id: 'review', name: 'Review', description: null }],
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
  getOpenCodeSession,
  switchOpenCodeAgent,
  switchOpenCodeModel,
} from '../api/opencode'

function setup(overrides: Partial<Parameters<typeof OpenCodeControls>[0]> = {}) {
  const props = {
    threadId: 9,
    disabled: false,
    onCommandSelected: vi.fn(),
    onRunSkill: vi.fn(),
    ...overrides,
  }
  render(<OpenCodeControls {...props} />)
  return props
}

beforeEach(() => {
  cleanup()
  vi.mocked(switchOpenCodeAgent).mockClear()
  vi.mocked(switchOpenCodeModel).mockClear()
})

describe('OpenCodeControls', () => {
  it('test_shows_current_agent_and_switches_it', async () => {
    setup()

    const agent = (await screen.findByLabelText('OpenCode agent')) as HTMLSelectElement
    await waitFor(() => expect(agent.value).toBe('ask-chat'))

    await userEvent.selectOptions(agent, 'build-chat')

    await waitFor(() => expect(switchOpenCodeAgent).toHaveBeenCalledWith(9, 'build-chat'))
    expect(agent.value).toBe('build-chat')
  })

  it('test_model_picker_switches_the_session_model', async () => {
    setup()

    const model = (await screen.findByLabelText('OpenCode model')) as HTMLSelectElement
    await waitFor(() => expect(model.value).toBe('openai/gpt-test'))

    await userEvent.selectOptions(model, 'openai/gpt-test')

    expect(model.value).toBe('openai/gpt-test')
  })

  it('test_agent_switch_error_is_shown_and_value_restored', async () => {
    vi.mocked(switchOpenCodeAgent).mockRejectedValueOnce(new Error('agent locked'))
    setup()

    const agent = (await screen.findByLabelText('OpenCode agent')) as HTMLSelectElement
    await waitFor(() => expect(agent.value).toBe('ask-chat'))

    await userEvent.selectOptions(agent, 'build-chat')

    expect(await screen.findByText('agent locked')).toBeTruthy()
    expect(agent.value).toBe('ask-chat')
    // Session fetch still happened once for the initial state.
    expect(getOpenCodeSession).toHaveBeenCalledWith(9)
  })

  it('reports the live agent on load and after a successful switch', async () => {
    const props = setup({ onAgentChange: vi.fn() })
    const onAgentChange = props.onAgentChange as ReturnType<typeof vi.fn>

    const agent = (await screen.findByLabelText('OpenCode agent')) as HTMLSelectElement
    await waitFor(() => expect(agent.value).toBe('ask-chat'))
    await waitFor(() => expect(onAgentChange).toHaveBeenCalledWith('ask-chat'))

    await userEvent.selectOptions(agent, 'build-chat')

    await waitFor(() => expect(onAgentChange).toHaveBeenLastCalledWith('build-chat'))
  })

  it('does not report the agent when a switch fails', async () => {
    vi.mocked(switchOpenCodeAgent).mockRejectedValueOnce(new Error('agent locked'))
    const props = setup({ onAgentChange: vi.fn() })
    const onAgentChange = props.onAgentChange as ReturnType<typeof vi.fn>

    const agent = (await screen.findByLabelText('OpenCode agent')) as HTMLSelectElement
    await waitFor(() => expect(agent.value).toBe('ask-chat'))
    onAgentChange.mockClear()

    await userEvent.selectOptions(agent, 'build-chat')

    expect(await screen.findByText('agent locked')).toBeTruthy()
    expect(onAgentChange).not.toHaveBeenCalledWith('build-chat')
  })

  it('syncs the variant after an agent switch', async () => {
    vi.mocked(getOpenCodeSession)
      .mockResolvedValueOnce({ thread_id: 9, agent: 'ask-chat', workspace: '/tmp', model: 'openai/gpt-test#high' })
      .mockResolvedValueOnce({ thread_id: 9, agent: 'build-chat', workspace: '/tmp', model: 'openai/gpt-test#low' })
    setup()
    const agent = (await screen.findByLabelText('OpenCode agent')) as HTMLSelectElement
    await waitFor(() => expect(agent.value).toBe('ask-chat'))
    const variant = (await screen.findByLabelText('OpenCode variant')) as HTMLSelectElement
    await waitFor(() => expect(variant.value).toBe('high'))
    await userEvent.selectOptions(agent, 'build-chat')
    await waitFor(() => expect(variant.value).toBe('low'))
  })

  it('test_variant_picker_switches_with_model', async () => {
    setup()

    const variant = (await screen.findByLabelText('OpenCode variant')) as HTMLSelectElement
    await waitFor(() => expect(variant.value).toBe('high'))

    await userEvent.selectOptions(variant, 'low')

    await waitFor(() =>
      expect(switchOpenCodeModel).toHaveBeenCalledWith(9, 'openai/gpt-test#low'),
    )
  })

  it('test_commands_and_skills_are_offered', async () => {
    const props = setup()

    const command = await screen.findByLabelText('Run OpenCode command')
    await userEvent.selectOptions(command, 'init')

    const skill = screen.getByLabelText('Use OpenCode skill')
    await userEvent.selectOptions(skill, 'review')

    expect(props.onCommandSelected).toHaveBeenCalledWith('init')
    expect(props.onRunSkill).toHaveBeenCalledWith('review')
    expect(switchOpenCodeModel).not.toHaveBeenCalled()
  })
})

describe('OpenCodeControls rollback', () => {
  it('restores the previous variant when the switch fails', async () => {
    vi.mocked(switchOpenCodeModel).mockRejectedValueOnce(new Error('model locked'))
    setup()

    const variant = (await screen.findByLabelText('OpenCode variant')) as HTMLSelectElement
    await waitFor(() => expect(variant.value).toBe('high'))

    await userEvent.selectOptions(variant, 'low')

    expect(await screen.findByText('model locked')).toBeTruthy()
    expect(variant.value).toBe('high')
  })
})
