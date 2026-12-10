import { act, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Toaster } from './Toaster'
import { subscribeToast, toast } from '../lib/toast'
import { useCopy } from '../hooks/useCopy'

describe('Toaster', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('shows the message and clears after 1500ms', () => {
    vi.useFakeTimers()
    render(<Toaster />)

    act(() => toast('Copied'))
    expect(screen.getByRole('status').textContent).toBe('Copied')

    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('emits on copy success and stays silent on failure', async () => {
    const listener = vi.fn()
    const unsubscribe = subscribeToast(listener)
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const { result } = renderHook(() => useCopy())

    await act(async () => {
      await result.current.copy('hello')
    })
    expect(listener).toHaveBeenCalledWith('Copied')

    writeText.mockRejectedValue(new Error('blocked'))
    await act(async () => {
      await result.current.copy('hello')
    })
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
  })
})
