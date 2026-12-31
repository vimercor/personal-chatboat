/** Tests for ErrorBanner: alert role, optional Retry/Dismiss actions. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { ErrorBanner } from './ErrorBanner'

beforeEach(() => cleanup())

describe('ErrorBanner', () => {
  it('announces the message as an alert', () => {
    render(<ErrorBanner message="provider down" />)
    const banner = screen.getByRole('alert')
    expect(banner.textContent).toContain('provider down')
    expect(banner.getAttribute('data-testid')).toBe('error-banner')
  })

  it('calls onRetry and onDismiss from the named buttons', () => {
    const onRetry = vi.fn()
    const onDismiss = vi.fn()
    render(<ErrorBanner message="boom" onRetry={onRetry} onDismiss={onDismiss} />)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onDismiss).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('hides the actions without handlers', () => {
    render(<ErrorBanner message="boom" />)
    expect(screen.queryByRole('button')).toBeNull()
  })
})
