import { describe, expect, it, vi } from 'vitest'
import { subscribeToast, toast } from './toast'

describe('toast', () => {
  it('notifies subscribers', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeToast(listener)

    toast('Copied')

    expect(listener).toHaveBeenCalledWith('Copied')
    unsubscribe()
  })

  it('stops notifying after unsubscribe', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeToast(listener)
    unsubscribe()

    toast('Copied')

    expect(listener).not.toHaveBeenCalled()
  })
})
