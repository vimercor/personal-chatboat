/** Guards the global jsdom geometry stub CodeMirror needs to measure text. */
import { expect, it } from 'vitest'

it('gives jsdom Range the geometry methods CodeMirror measures with', () => {
  const range = document.createRange()
  expect(typeof range.getClientRects).toBe('function')
  expect(range.getClientRects()).toEqual([])
  expect(range.getBoundingClientRect().width).toBe(0)
})
