import { describe, expect, it } from 'vitest'
import { countLaterMessages, editNoticeText } from './editNotice'
import type { Message } from '../types'

function m(id: number, role: Message['role']): Message {
  return {
    id,
    thread_id: 1,
    role,
    content: 'x',
    status: 'complete',
    created_at: '2026-01-01T00:00:00Z',
  }
}

describe('countLaterMessages', () => {
  const rows = [m(1, 'user'), m(2, 'assistant'), m(3, 'context'), m(4, 'user')]

  it('counts the rows after the index, excluding context rows', () => {
    expect(countLaterMessages(rows, 0)).toBe(2)
    expect(countLaterMessages(rows, 1)).toBe(1)
  })

  it('counts nothing after the final row', () => {
    expect(countLaterMessages(rows, 3)).toBe(0)
  })
})

describe('editNoticeText', () => {
  it('is null when nothing will be replaced', () => {
    expect(editNoticeText(0)).toBeNull()
    expect(editNoticeText(-1)).toBeNull()
  })

  it('uses the singular and plural forms', () => {
    expect(editNoticeText(1)).toBe('1 later reply will be replaced.')
    expect(editNoticeText(3)).toBe('3 later replies will be replaced.')
  })
})
