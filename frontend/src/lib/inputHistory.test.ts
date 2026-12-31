import { beforeEach, describe, expect, it } from 'vitest'
import {
  INPUT_HISTORY_STORAGE_KEY,
  MAX_INPUT_HISTORY,
  appendInputHistory,
  readInputHistory,
} from './inputHistory'

beforeEach(() => localStorage.clear())

describe('inputHistory', () => {
  it('keeps history per thread and collapses consecutive duplicates', () => {
    appendInputHistory(1, 'first')
    appendInputHistory(1, 'second')
    appendInputHistory(1, 'second')
    appendInputHistory(2, 'other')
    expect(readInputHistory(1)).toEqual(['first', 'second'])
    expect(readInputHistory(2)).toEqual(['other'])
  })

  it('caps at 50 entries keeping the newest', () => {
    for (let i = 0; i < 55; i++) appendInputHistory(1, `m${i}`)
    const history = readInputHistory(1)
    expect(history).toHaveLength(MAX_INPUT_HISTORY)
    expect(history[0]).toBe('m5')
    expect(history[49]).toBe('m54')
  })

  it('ignores empty text and corrupt storage', () => {
    appendInputHistory(1, '   ')
    expect(readInputHistory(1)).toEqual([])
    localStorage.setItem(INPUT_HISTORY_STORAGE_KEY, 'not json')
    expect(readInputHistory(1)).toEqual([])
    expect(appendInputHistory(1, 'ok')).toEqual(['ok'])
  })
})
