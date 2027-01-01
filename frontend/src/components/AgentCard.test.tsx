import { beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { AgentCard } from './AgentCard'
import { OpenCodeAgentCard } from './OpenCodeAgentCard'
import type { Agent } from '../types'
import type { OpenCodeAgent } from '../api/opencode'

const agent: Agent = {
  id: 1,
  name: 'Helper',
  system_prompt: 'be helpful',
  model: 'deepseek/deepseek-v4.1-flash',
  temperature: 0.7,
  memory_key: 'helper-a1b2',
  created_at: '2026-01-01T00:00:00Z',
}

beforeEach(cleanup)

describe('AgentCard', () => {
  it('renders the full card with initial, name, mono model, temperature, memory key, and provider pill', () => {
    const { container } = render(<AgentCard agent={agent} />)

    expect(container.querySelector('[data-variant="full"]')).toBeTruthy()
    expect(screen.getByTestId('agent-avatar').textContent).toBe('H')
    expect(screen.getByText('Helper')).toBeTruthy()
    const model = screen.getByText('deepseek/deepseek-v4.1-flash')
    expect(model.className).toContain('font-mono')
    expect(screen.getByText(/temperature/i).textContent).toContain('0.7')
    expect(screen.getByText('helper-a1b2')).toBeTruthy()
    expect(screen.getByTestId('agent-provider-pill').textContent).toBe('deepseek')
  })

  it('derives the provider pill from the text before the first slash', () => {
    render(
      <AgentCard
        agent={{ ...agent, model: 'openrouter/anthropic/claude-3' }}
      />,
    )

    expect(screen.getByTestId('agent-provider-pill').textContent).toBe(
      'openrouter',
    )
  })

  it('omits the provider pill when the model has no slash', () => {
    render(<AgentCard agent={{ ...agent, model: 'gpt-4o' }} />)

    expect(screen.queryByTestId('agent-provider-pill')).toBeNull()
    expect(screen.getByText('gpt-4o')).toBeTruthy()
  })

  it('omits the memory key when it is empty', () => {
    render(<AgentCard agent={{ ...agent, memory_key: '' }} />)

    expect(screen.queryByText(/memory key/i)).toBeNull()
    expect(screen.getByText(/temperature/i)).toBeTruthy()
  })

  it('renders the compact variant without temperature or memory key', () => {
    const { container } = render(
      <AgentCard agent={agent} variant="compact" />,
    )

    expect(container.querySelector('[data-variant="compact"]')).toBeTruthy()
    expect(screen.getByTestId('agent-avatar').textContent).toBe('H')
    expect(screen.getByText('Helper')).toBeTruthy()
    expect(
      screen.getByText('deepseek/deepseek-v4.1-flash').className,
    ).toContain('font-mono')
    expect(screen.getByTestId('agent-provider-pill').textContent).toBe(
      'deepseek',
    )
    expect(screen.queryByText(/temperature/i)).toBeNull()
    expect(screen.queryByText('helper-a1b2')).toBeNull()
  })
})

const openCodeAgent: OpenCodeAgent = {
  name: 'ask-chat',
  description: 'Answer questions',
  mode: 'primary',
  hidden: true,
  model: 'openrouter/anthropic/claude-3',
  variant: 'high',
  permissions: [],
  steps: 15,
  system: 'Be helpful.',
}

describe('OpenCodeAgentCard', () => {
  it('renders the initial, name, provider pill, mono model, description, and meta', () => {
    render(<OpenCodeAgentCard agent={openCodeAgent} />)

    expect(screen.getByTestId('opencode-agent-avatar').textContent).toBe('A')
    expect(screen.getByText('ask-chat')).toBeTruthy()
    expect(
      screen.getByTestId('opencode-agent-provider-pill').textContent,
    ).toBe('openrouter')
    expect(
      screen.getByText('openrouter/anthropic/claude-3').className,
    ).toContain('font-mono')
    expect(screen.getByText('Answer questions')).toBeTruthy()
    expect(screen.getByText('steps 15')).toBeTruthy()
    expect(screen.getByText('variant high')).toBeTruthy()
  })

  it('omits the provider pill, description, and meta when absent', () => {
    render(
      <OpenCodeAgentCard
        agent={{
          ...openCodeAgent,
          model: 'gpt-4o',
          description: '',
          variant: null,
          steps: null,
        }}
      />,
    )

    expect(screen.queryByTestId('opencode-agent-provider-pill')).toBeNull()
    expect(screen.getByText('gpt-4o')).toBeTruthy()
    expect(screen.queryByText('Answer questions')).toBeNull()
    expect(screen.queryByText(/steps/)).toBeNull()
    expect(screen.queryByText(/variant/)).toBeNull()
  })
})
