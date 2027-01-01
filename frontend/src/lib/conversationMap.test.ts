import { describe, expect, it } from 'vitest'
import { buildTurns, turnForScroll } from './conversationMap'
import type { Message } from '../types'

let nextId = 1
function msg(role: Message['role'], content: string): Message {
  return {
    id: nextId++,
    thread_id: 1,
    role,
    content,
    status: 'complete',
    created_at: '2026-01-01T00:00:00Z',
  }
}

describe('buildTurns', () => {
  it('keeps only user turns and numbers them from 1', () => {
    const messages = [
      msg('context', 'system briefing'),
      msg('user', 'first question'),
      msg('assistant', 'first answer'),
      msg('system', 'note'),
      msg('user', 'second question'),
    ]

    const turns = buildTurns(messages)

    expect(turns).toHaveLength(2)
    expect(turns[0]).toMatchObject({ index: 1, preview: 'first question' })
    expect(turns[1]).toMatchObject({ index: 2, preview: 'second question' })
    expect(turns[0].messageId).toBe(messages[1].id)
    expect(turns[1].messageId).toBe(messages[4].id)
  })

  it('collapses whitespace in previews', () => {
    const turns = buildTurns([msg('user', '  hello \n\t  world  ')])

    expect(turns[0].preview).toBe('hello world')
  })

  it('includes the full verbatim user text alongside the preview', () => {
    const long = `  line one\nline two ${'x'.repeat(100)}  `
    const turns = buildTurns([msg('user', long)])

    expect(turns[0].text).toBe(long)
    expect(turns[0].preview).toBe(
      `line one line two ${'x'.repeat(80 - 'line one line two '.length)}…`,
    )
    expect(turns[0].text.length).toBeGreaterThan(turns[0].preview.length)
  })

  it('keeps empty content verbatim in text', () => {
    const turns = buildTurns([msg('user', '   \n ')])

    expect(turns[0].text).toBe('   \n ')
    expect(turns[0].preview).toBe('(empty)')
  })

  it('truncates long previews with an ellipsis at 80 characters', () => {
    const long = 'a'.repeat(100)
    const turns = buildTurns([msg('user', long)])

    expect(turns[0].preview).toBe('a'.repeat(80) + '…')
    expect(turns[0].preview.length).toBe(81)
  })

  it('keeps an exactly-80-character preview untouched', () => {
    const exact = 'b'.repeat(80)
    const turns = buildTurns([msg('user', exact)])

    expect(turns[0].preview).toBe(exact)
  })

  it('uses (empty) for blank or whitespace-only content', () => {
    const turns = buildTurns([msg('user', ''), msg('user', '   \n ')])
    expect(turns.map((turn) => turn.preview)).toEqual(['(empty)', '(empty)'])
  })
})

describe('turnForScroll', () => {
  const rows = [
    { id: 10, top: 0 },
    { id: 20, top: 200 },
    { id: 30, top: 500 },
  ]

  it('picks the last row at or above the viewport top plus a 1px tolerance', () => {
    expect(turnForScroll(rows, 0)).toBe(10)
    expect(turnForScroll(rows, 198)).toBe(10)
    expect(turnForScroll(rows, 198.5)).toBe(10)
    expect(turnForScroll(rows, 199)).toBe(20)
    expect(turnForScroll(rows, 499)).toBe(30)
    expect(turnForScroll(rows, 900)).toBe(30)
  })

  it('falls back to the first row when the viewport is above every row', () => {
    expect(turnForScroll([{ id: 42, top: 80 }], 0)).toBe(42)
  })

  it('returns null when there are no rows', () => {
    expect(turnForScroll([], 0)).toBeNull()
  })
})
