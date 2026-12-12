import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DRAFTS_STORAGE_KEY,
  clearDraft,
  readDrafts,
  setDraft,
  writeDrafts,
} from './drafts'

describe('drafts', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('round-trips drafts', () => {
    writeDrafts({ '1': 'hello', '2': 'world' })

    expect(readDrafts()).toEqual({ '1': 'hello', '2': 'world' })
  })

  it('treats corrupt JSON as empty', () => {
    localStorage.setItem(DRAFTS_STORAGE_KEY, '{not json')

    expect(readDrafts()).toEqual({})
  })

  it('drops non-string and empty entries', () => {
    localStorage.setItem(
      DRAFTS_STORAGE_KEY,
      JSON.stringify({ '1': 'keep', '2': '', '3': 3 }),
    )

    expect(readDrafts()).toEqual({ '1': 'keep' })
  })

  it('isolates two threads', () => {
    let drafts = setDraft({}, 1, 'one')
    drafts = setDraft(drafts, 2, 'two')

    expect(drafts).toEqual({ '1': 'one', '2': 'two' })
    expect(clearDraft(drafts, 1)).toEqual({ '2': 'two' })
  })

  it('does not throw when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })

    expect(() => writeDrafts({ '1': 'x' })).not.toThrow()
    expect(readDrafts()).toEqual({})
  })
})
