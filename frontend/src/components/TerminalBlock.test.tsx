import { describe, it, expect, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { TerminalBlock } from './TerminalBlock'

beforeEach(cleanup)

describe('TerminalBlock', () => {
  it('shows the command even without output', () => {
    render(<TerminalBlock command="echo hello" />)
    expect(screen.getByText('$ echo hello')).toBeTruthy()
    expect(document.querySelector('pre')).toBeNull()
  })

  it('renders a bounded scrollable wrapping output block', () => {
    const { container } = render(
      <TerminalBlock command="seq 10" output={'line one\nline two'} />,
    )
    const card = container.firstElementChild as HTMLElement
    expect(card.className).toContain('rounded-[var(--radius-md)]')
    expect(card.style.backgroundColor).toBe('var(--surface)')
    expect(card.style.borderColor).toBe('var(--edge)')

    const command = screen.getByText('$ seq 10')
    expect(command.className).toContain('font-mono')
    expect(command.className).toContain('whitespace-pre-wrap')

    const output = screen.getByText(/line one/)
    expect(output.tagName).toBe('PRE')
    expect(output.textContent).toBe('line one\nline two')
    expect(output.className).toContain('max-h-64')
    expect(output.className).toContain('overflow-y-auto')
    expect(output.className).toContain('whitespace-pre-wrap')
    expect(output.className).toContain('break-words')
  })

  it('renders errors in the danger colour', () => {
    render(
      <TerminalBlock
        command="ls missing"
        output="partial"
        error="ls: cannot access 'missing'"
        status="failed"
      />,
    )
    const error = screen.getByText(/cannot access/)
    expect(error.tagName).toBe('PRE')
    expect(error.style.color).toBe('var(--danger)')
    expect(error.closest('[data-status="failed"]')).toBeTruthy()
  })
})
