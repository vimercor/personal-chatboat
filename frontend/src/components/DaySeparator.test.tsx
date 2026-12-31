import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { DaySeparator } from './DaySeparator'

beforeEach(() => {
  cleanup()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 31, 12, 0))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('DaySeparator', () => {
  it('renders a labelled separator', () => {
    render(<DaySeparator iso={new Date(2026, 11, 31, 9, 0).toISOString()} />)

    const separator = screen.getByRole('separator', { name: 'Today' })
    expect(separator.textContent).toBe('Today')
  })

  it('renders nothing for an invalid timestamp', () => {
    const { container } = render(<DaySeparator iso="not a date" />)

    expect(container.firstChild).toBeNull()
  })
})
