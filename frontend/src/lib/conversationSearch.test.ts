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
  it('finds one hit per case-insensitive occurrence across user and assistant rows in message order', () => {
    const messages = [
      msg('user', 'Needle in the haystack'),
      msg('assistant', 'Another NEEDLE and a needle'),
    ]

    expect(findMatches(messages, 'needle')).toEqual([
      { messageId: messages[0].id, occurrence: 0 },
      { messageId: messages[1].id, occurrence: 0 },
      { messageId: messages[1].id, occurrence: 1 },
    ])
  })

  it('excludes context and system rows', () => {
    const messages = [
      msg('context', 'needle briefing'),
      msg('system', 'needle instruction'),
      msg('user', 'needle question'),
    ]

    expect(findMatches(messages, 'needle')).toEqual([
      { messageId: messages[2].id, occurrence: 0 },
    ])
  })

  it('returns non-overlapping occurrences per message with 0-based occurrence indexes', () => {
    const message = msg('assistant', 'aaaa')
    expect(findMatches([message], 'aa')).toEqual([
      { messageId: message.id, occurrence: 0 },
      { messageId: message.id, occurrence: 1 },
    ])
  })

  it('trims the query and ignores empty or whitespace-only queries', () => {
    const message = msg('user', 'find the needle')
    expect(findMatches([message], '  NEEDLE  ')).toEqual([
      { messageId: message.id, occurrence: 0 },
    ])
    expect(findMatches([message], '')).toEqual([])
    expect(findMatches([message], '   ')).toEqual([])
  })

  it('skips messages without a match', () => {
    const messages = [msg('user', 'nothing here'), msg('assistant', 'still nothing')]
    expect(findMatches(messages, 'needle')).toEqual([])
  })

  it('counts assistant markdown rendered text, not link destinations or fence info', () => {
    const link = msg('assistant', '[OpenCode](https://opencode.ai)')
    expect(findMatches([link], 'opencode')).toEqual([
      { messageId: link.id, occurrence: 0 },
    ])

    const linkTextOnly = msg('assistant', '[docs](https://opencode.ai)')
    expect(findMatches([linkTextOnly], 'opencode')).toEqual([])

    const fence = msg('assistant', '```python\npython\n```')
    expect(findMatches([fence], 'python')).toEqual([
      { messageId: fence.id, occurrence: 0 },
    ])

    const langOnly = msg('assistant', '```python\nprint("hi")\n```')
    expect(findMatches([langOnly], 'python')).toEqual([])
  })

  it('counts escaped markdown rendered text and ignores emphasis markers', () => {
    const escaped = msg('assistant', '\\*star\\*')
    expect(findMatches([escaped], 'star')).toEqual([
      { messageId: escaped.id, occurrence: 0 },
    ])
    expect(findMatches([escaped], '*')).toEqual([
      { messageId: escaped.id, occurrence: 0 },
      { messageId: escaped.id, occurrence: 1 },
    ])

    const emphasis = msg('assistant', '**bold** and _em_ and `code`')
    expect(findMatches([emphasis], '*')).toEqual([])
    expect(findMatches([emphasis], '_')).toEqual([])
  })
})

describe('stepHit', () => {
  const hits = [
    { messageId: 1, occurrence: 0 },
    { messageId: 2, occurrence: 0 },
    { messageId: 2, occurrence: 1 },
    { messageId: 3, occurrence: 0 },
  ]

  it('returns null when there are no hits', () => {
    expect(stepHit([], null, 1)).toBeNull()
    expect(stepHit([], 0, -1)).toBeNull()
  })

  it('starts at the first hit when moving next from null', () => {
    expect(stepHit(hits, null, 1)).toBe(0)
  })

  it('starts at the last hit when moving previous from null', () => {
    expect(stepHit(hits, null, -1)).toBe(3)
  })

  it('wraps forward and backward across occurrence hits', () => {
    expect(stepHit(hits, 3, 1)).toBe(0)
    expect(stepHit(hits, 0, -1)).toBe(3)
    expect(stepHit(hits, 0, 1)).toBe(1)
    expect(stepHit(hits, 1, 1)).toBe(2)
    expect(stepHit(hits, 2, -1)).toBe(1)
  })

  it('steps within a single message occurrences and wraps at the ends', () => {
    const sameMessage = [
      { messageId: 7, occurrence: 0 },
      { messageId: 7, occurrence: 1 },
    ]
    expect(stepHit(sameMessage, 0, 1)).toBe(1)
    expect(stepHit(sameMessage, 1, 1)).toBe(0)
    expect(stepHit(sameMessage, 0, -1)).toBe(1)
  })
})
