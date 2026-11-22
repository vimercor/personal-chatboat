import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { ThinkingBlock } from './ThinkingBlock'

describe('ThinkingBlock', () => {
  beforeEach(cleanup)

  it('renders nothing when there is no reasoning text', () => {
    const { container } = render(<ThinkingBlock text="" streaming={false} />)
    expect(container.querySelector('[data-testid="thinking-block"]')).toBeNull()
    expect(container.textContent).toBe('')
  })

  it('renders the reasoning text and a Thinking summary', () => {
    render(<ThinkingBlock text="weighing the options" streaming={false} />)
    const block = screen.getByTestId('thinking-block')
    expect(block.textContent).toContain('weighing the options')
    expect(screen.getByText('Thinking')).toBeTruthy()
    expect(block.querySelector('summary')).toBeTruthy()
  })

  it('shows a streaming hint while thinking', () => {
    render(<ThinkingBlock text="still going" streaming={true} />)
    expect(screen.getByTestId('thinking-block').textContent).toMatch(/thinking/i)
  })
})
