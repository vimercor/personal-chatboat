import { describe, expect, it } from 'vitest'
import { findMatches, stepHit } from './conversationSearch'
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

describe('findMatches', () => {
  it('finds case-insensitive matches across user and assistant rows in message order', () => {
    const messages = [
      msg('user', 'Needle in the haystack'),
      msg('assistant', 'Another NEEDLE and a needle'),
    ]

    expect(findMatches(messages, 'needle')).toEqual([
      { messageId: messages[0].id, occurrences: 1 },
      { messageId: messages[1].id, occurrences: 2 },
    ])
  })

  it('excludes context and system rows', () => {
    const messages = [
      msg('context', 'needle briefing'),
      msg('system', 'needle instruction'),
      msg('user', 'needle question'),
    ]

    expect(findMatches(messages, 'needle')).toEqual([
      { messageId: messages[2].id, occurrences: 1 },
    ])
  })

  it('counts non-overlapping occurrences per message', () => {
    const message = msg('assistant', 'aaaa')
    expect(findMatches([message], 'aa')).toEqual([
      { messageId: message.id, occurrences: 2 },
    ])
  })

  it('trims the query and ignores empty or whitespace-only queries', () => {
    const message = msg('user', 'find the needle')
    expect(findMatches([message], '  NEEDLE  ')).toEqual([
      { messageId: message.id, occurrences: 1 },
    ])
    expect(findMatches([message], '')).toEqual([])
    expect(findMatches([message], '   ')).toEqual([])
  })

  it('skips messages without a match', () => {
    const messages = [msg('user', 'nothing here'), msg('assistant', 'still nothing')]
    expect(findMatches(messages, 'needle')).toEqual([])
  })
})

describe('stepHit', () => {
  const hits = [
    { messageId: 1, occurrences: 1 },
    { messageId: 2, occurrences: 1 },
    { messageId: 3, occurrences: 1 },
  ]

  it('returns null when there are no hits', () => {
    expect(stepHit([], null, 1)).toBeNull()
    expect(stepHit([], 0, -1)).toBeNull()
  })

  it('starts at the first hit when moving next from null', () => {
    expect(stepHit(hits, null, 1)).toBe(0)
  })

  it('starts at the last hit when moving previous from null', () => {
    expect(stepHit(hits, null, -1)).toBe(2)
  })

  it('wraps forward and backward', () => {
    expect(stepHit(hits, 2, 1)).toBe(0)
    expect(stepHit(hits, 0, -1)).toBe(2)
    expect(stepHit(hits, 0, 1)).toBe(1)
    expect(stepHit(hits, 1, -1)).toBe(0)
  })
})
