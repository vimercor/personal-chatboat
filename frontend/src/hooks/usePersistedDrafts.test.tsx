import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { DRAFTS_STORAGE_KEY, readDrafts, type DraftMap } from '../lib/drafts'
import {
  DRAFT_WRITE_DEBOUNCE_MS,
  usePersistedDrafts,
} from './usePersistedDrafts'

function useHarness(initial: DraftMap) {
  return renderHook(
    ({ drafts }: { drafts: DraftMap }) => usePersistedDrafts(drafts),
    { initialProps: { drafts: initial } },
  )
}

describe('usePersistedDrafts', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('writes the latest drafts once after the trailing debounce', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const draftWrites = () =>
      setItem.mock.calls.filter(([key]) => key === DRAFTS_STORAGE_KEY).length
    const { rerender } = useHarness({})

    rerender({ drafts: { '10': 'h' } })
    rerender({ drafts: { '10': 'he' } })
    rerender({ drafts: { '10': 'hello' } })

    expect(draftWrites()).toBe(0)
    act(() => vi.advanceTimersByTime(DRAFT_WRITE_DEBOUNCE_MS - 1))
    expect(draftWrites()).toBe(0)
    act(() => vi.advanceTimersByTime(1))
    expect(draftWrites()).toBe(1)
    expect(readDrafts()).toEqual({ '10': 'hello' })

    act(() => vi.advanceTimersByTime(DRAFT_WRITE_DEBOUNCE_MS * 2))
    expect(draftWrites()).toBe(1)
  })

  it('does not write when the drafts do not change', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    useHarness({ '10': 'same' })
    act(() => vi.advanceTimersByTime(DRAFT_WRITE_DEBOUNCE_MS * 2))
    expect(
      setItem.mock.calls.filter(([key]) => key === DRAFTS_STORAGE_KEY),
    ).toHaveLength(0)
  })

  it('flushes a pending draft on beforeunload and cancels the timer', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const draftWrites = () =>
      setItem.mock.calls.filter(([key]) => key === DRAFTS_STORAGE_KEY).length
    const { rerender } = useHarness({})
    rerender({ drafts: { '10': 'pending' } })

    window.dispatchEvent(new Event('beforeunload'))

    expect(draftWrites()).toBe(1)
    expect(readDrafts()).toEqual({ '10': 'pending' })
    act(() => vi.advanceTimersByTime(DRAFT_WRITE_DEBOUNCE_MS * 2))
    expect(draftWrites()).toBe(1)
  })

  it('flushes a pending draft on unmount', () => {
    const { rerender, unmount } = useHarness({})
    rerender({ drafts: { '10': 'unmounted' } })
    expect(readDrafts()).toEqual({})

    unmount()

    expect(readDrafts()).toEqual({ '10': 'unmounted' })
  })

  it('exposes a flush callback for thread switches', () => {
    const { rerender, result } = useHarness({})
    rerender({ drafts: { '10': 'switching' } })
    expect(readDrafts()).toEqual({})

    act(() => result.current())

    expect(readDrafts()).toEqual({ '10': 'switching' })
  })
})
