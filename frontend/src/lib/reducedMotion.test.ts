import { afterEach, describe, expect, it, vi } from 'vitest'
import { prefersReducedMotion } from './reducedMotion'

function setMatchMedia(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches })),
  })
}

afterEach(() => {
  delete (window as { matchMedia?: unknown }).matchMedia
})

describe('prefersReducedMotion', () => {
  it('reports the media query result', () => {
    setMatchMedia(true)
    expect(prefersReducedMotion()).toBe(true)

    setMatchMedia(false)
    expect(prefersReducedMotion()).toBe(false)
  })

  it('is false when matchMedia is unavailable', () => {
    delete (window as { matchMedia?: unknown }).matchMedia
    expect(prefersReducedMotion()).toBe(false)
  })
})
