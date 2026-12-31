/** Tests for CostMeter: cost pill, token split, detail title, empty usage. */
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { CostMeter } from './CostMeter'

beforeEach(() => cleanup())

describe('CostMeter', () => {
  it('shows cost and token split with a detail title', () => {
    render(
      <CostMeter
        usage={{ cost: 0.0042, tokens: { input: 12300, output: 4500, cache: { read: 1000 } } }}
      />,
    )
    const meter = screen.getByRole('status', { name: 'Cost $0.0042, 12.3k in / 4.5k out' })
    expect(meter.getAttribute('data-testid')).toBe('cost-meter')
    expect(meter.getAttribute('title')).toBe('Input 12.3k · Output 4.5k · Cache read 1k')
    expect(screen.getByText('$0.0042')).toBeTruthy()
    expect(screen.getByText('12.3k in / 4.5k out')).toBeTruthy()
  })

  it('renders nothing for null or empty usage', () => {
    const { container, rerender } = render(<CostMeter usage={null} />)
    expect(container.firstChild).toBeNull()
    rerender(<CostMeter usage={{}} />)
    expect(container.firstChild).toBeNull()
    rerender(<CostMeter usage={{ cost: null, tokens: {} }} />)
    expect(container.firstChild).toBeNull()
  })

  it('shows only the cost when tokens are missing', () => {
    render(<CostMeter usage={{ cost: 0.0123 }} />)
    const meter = screen.getByRole('status', { name: 'Cost $0.0123' })
    expect(meter.textContent).toBe('$0.0123')
    expect(meter.hasAttribute('title')).toBe(false)
  })

  it('shows only the tokens when cost is missing', () => {
    render(<CostMeter usage={{ tokens: { prompt: 10, completion: 4 } }} />)
    const meter = screen.getByRole('status', { name: '10 in / 4 out' })
    expect(meter.textContent).toBe('10 in / 4 out')
  })
})
