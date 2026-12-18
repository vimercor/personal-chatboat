import { beforeEach, expect, it } from 'vitest'
import {
  RECENT_LIMIT,
  RECENT_STORAGE_KEY,
  pushRecent,
  readRecent,
  writeRecent,
} from './recentThreads'

beforeEach(() => localStorage.clear())

it('returns an empty list when nothing is stored', () => {
  expect(readRecent()).toEqual([])
})

it('ignores garbage instead of throwing', () => {
  localStorage.setItem(RECENT_STORAGE_KEY, '{"nope":1}')
  expect(readRecent()).toEqual([])
  localStorage.setItem(RECENT_STORAGE_KEY, 'not json')
  expect(readRecent()).toEqual([])
})

it('round-trips ids in order', () => {
  writeRecent([3, 1, 2])
  expect(readRecent()).toEqual([3, 1, 2])
})

it('moves an existing id to the front without duplicating it', () => {
  expect(pushRecent([1, 2, 3], 2)).toEqual([2, 1, 3])
})

it('drops non-integer and non-positive entries', () => {
  expect(pushRecent([1.5, -2, 0, 7], 3)).toEqual([3, 7])
})

it('truncates to the limit, newest first', () => {
  const ids = Array.from({ length: RECENT_LIMIT }, (_, index) => index + 1)
  const next = pushRecent(ids, 99)
  expect(next).toHaveLength(RECENT_LIMIT)
  expect(next[0]).toBe(99)
})

it('removes the key when the list empties', () => {
  writeRecent([])
  expect(localStorage.getItem(RECENT_STORAGE_KEY)).toBeNull()
})
