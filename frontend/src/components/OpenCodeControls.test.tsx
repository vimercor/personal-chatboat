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
    agents: ['build', 'plan'],
  }),
  getOpenCodeSession: vi.fn().mockResolvedValue({
    thread_id: 9,
    agent: 'plan',
    workspace: '/tmp',
    model: 'openai/gpt-test',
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
    onRunCommand: vi.fn(),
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
    await waitFor(() => expect(agent.value).toBe('plan'))

    await userEvent.selectOptions(agent, 'build')

    await waitFor(() => expect(switchOpenCodeAgent).toHaveBeenCalledWith(9, 'build'))
    expect(agent.value).toBe('build')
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
    await waitFor(() => expect(agent.value).toBe('plan'))

    await userEvent.selectOptions(agent, 'build')

    expect(await screen.findByText('agent locked')).toBeTruthy()
    expect(agent.value).toBe('plan')
    // Session fetch still happened once for the initial state.
    expect(getOpenCodeSession).toHaveBeenCalledWith(9)
  })

  it('reports the live agent on load and after a successful switch', async () => {
    const props = setup({ onAgentChange: vi.fn() })
    const onAgentChange = props.onAgentChange as ReturnType<typeof vi.fn>

    const agent = (await screen.findByLabelText('OpenCode agent')) as HTMLSelectElement
    await waitFor(() => expect(agent.value).toBe('plan'))
    await waitFor(() => expect(onAgentChange).toHaveBeenCalledWith('plan'))

    await userEvent.selectOptions(agent, 'build')

    await waitFor(() => expect(onAgentChange).toHaveBeenLastCalledWith('build'))
  })

  it('does not report the agent when a switch fails', async () => {
    vi.mocked(switchOpenCodeAgent).mockRejectedValueOnce(new Error('agent locked'))
    const props = setup({ onAgentChange: vi.fn() })
    const onAgentChange = props.onAgentChange as ReturnType<typeof vi.fn>

    const agent = (await screen.findByLabelText('OpenCode agent')) as HTMLSelectElement
    await waitFor(() => expect(agent.value).toBe('plan'))
    onAgentChange.mockClear()

    await userEvent.selectOptions(agent, 'build')

    expect(await screen.findByText('agent locked')).toBeTruthy()
    expect(onAgentChange).not.toHaveBeenCalledWith('build')
  })

  it('test_commands_and_skills_are_offered', async () => {
    const props = setup()

    const command = await screen.findByLabelText('Run OpenCode command')
    await userEvent.selectOptions(command, 'init')

    const skill = screen.getByLabelText('Use OpenCode skill')
    await userEvent.selectOptions(skill, 'review')

    expect(props.onRunCommand).toHaveBeenCalledWith('init')
    expect(props.onRunSkill).toHaveBeenCalledWith('review')
    expect(switchOpenCodeModel).not.toHaveBeenCalled()
  })
})
