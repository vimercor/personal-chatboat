import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

/**
 * Vitest globals are off in this project, so @testing-library/react's
 * auto-cleanup never registers; unmounted DOM leaks between tests in a file.
 * Unmount explicitly after every test.
 */
afterEach(cleanup)

/**
 * jsdom has no layout: Range#getClientRects and Range#getBoundingClientRect are
 * missing, and CodeMirror calls them from its measure loop in a
 * requestAnimationFrame — after the test body, as an unhandled TypeError.
 * Stubbing them once here keeps every test file quiet.
 */
Range.prototype.getClientRects = () => [] as unknown as DOMRectList
Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0)

/**
 * jsdom has no ResizeObserver either; assistant-ui's thread viewport attaches
 * one to measure itself, which throws on mount without the stub.
 */
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
}
