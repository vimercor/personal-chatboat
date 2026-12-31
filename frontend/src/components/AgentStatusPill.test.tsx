import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentStatusPill } from './AgentStatusPill'
import type { AgentStatus } from '../lib/agentStatus'

afterEach(() => cleanup())

describe('AgentStatusPill', () => {
  it('renders nothing for a null status', () => {
    const { container } = render(<AgentStatusPill status={null} />)
    expect(container.childElementCount).toBe(0)
    expect(screen.queryByTestId('agent-status')).toBeNull()
  })

  it('renders an accessible status with the label and active pulse dot', () => {
    const status: AgentStatus = { label: 'Thinking…', tone: 'active' }
    render(<AgentStatusPill status={status} />)
    const pill = screen.getByRole('status')
    expect(pill.textContent).toBe('Thinking…')
    expect(pill.getAttribute('aria-live')).toBe('polite')
    expect(pill.getAttribute('data-tone')).toBe('active')
    expect(pill.style.color).toBe('var(--accent)')
    const dot = pill.querySelector('[aria-hidden="true"]')
    expect(dot?.className).toContain('animate-pulse')
  })

  it('renders the waiting tone without a pulse', () => {
    render(<AgentStatusPill status={{ label: 'Waiting for you', tone: 'waiting' }} />)
    const pill = screen.getByTestId('agent-status')
    expect(pill.textContent).toBe('Waiting for you')
    expect(pill.getAttribute('data-tone')).toBe('waiting')
    expect(pill.style.color).toBe('var(--accent)')
    const dot = pill.querySelector('[aria-hidden="true"]')
    expect(dot?.className).not.toContain('animate-pulse')
  })

  it('renders the error tone in the danger colour', () => {
    render(<AgentStatusPill status={{ label: 'Run failed', tone: 'error' }} />)
    const pill = screen.getByTestId('agent-status')
    expect(pill.textContent).toBe('Run failed')
    expect(pill.getAttribute('data-tone')).toBe('error')
    expect(pill.style.color).toBe('var(--danger)')
  })

  it('renders the muted tone in the muted ink colour', () => {
    render(<AgentStatusPill status={{ label: 'Stopped', tone: 'muted' }} />)
    const pill = screen.getByTestId('agent-status')
    expect(pill.textContent).toBe('Stopped')
    expect(pill.getAttribute('data-tone')).toBe('muted')
    expect(pill.style.color).toBe('var(--ink-muted)')
  })
})
