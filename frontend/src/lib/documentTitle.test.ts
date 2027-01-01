/** Guards the browser tab title: a chat is named, everything else is plain. */
import { expect, it } from 'vitest'
import { documentTitle } from './documentTitle'

it('names the open chat in the tab title', () => {
  expect(documentTitle('Weekly plan')).toBe('Chat - Weekly plan')
})

it('falls back to the plain product name without a chat', () => {
  expect(documentTitle(null)).toBe('Chat')
  expect(documentTitle(undefined)).toBe('Chat')
  expect(documentTitle('')).toBe('Chat')
  expect(documentTitle('   ')).toBe('Chat')
})

it('trims the ends but keeps the title as written', () => {
  expect(documentTitle('  Fix  the   parser  ')).toBe('Chat - Fix  the   parser')
})