import { beforeEach, describe, expect, it } from 'vitest'
import {
  FAVORITE_MODELS_STORAGE_KEY,
  readFavoriteModels,
  toggleFavoriteModel,
  writeFavoriteModels,
} from './favoriteModels'

beforeEach(() => localStorage.clear())

describe('favoriteModels', () => {
  it('reads empty for missing, corrupt, or non-array storage', () => {
    expect(readFavoriteModels()).toEqual([])
    localStorage.setItem(FAVORITE_MODELS_STORAGE_KEY, 'not json')
    expect(readFavoriteModels()).toEqual([])
    localStorage.setItem(FAVORITE_MODELS_STORAGE_KEY, '{"a":1}')
    expect(readFavoriteModels()).toEqual([])
  })

  it('writes deduped strings and removes the key when empty', () => {
    writeFavoriteModels(['a/b', 'a/b', 'c/d'])
    expect(readFavoriteModels()).toEqual(['a/b', 'c/d'])
    writeFavoriteModels([])
    expect(localStorage.getItem(FAVORITE_MODELS_STORAGE_KEY)).toBeNull()
  })

  it('toggles ids without mutating the input', () => {
    const start = ['a/b']
    expect(toggleFavoriteModel(start, 'c/d')).toEqual(['a/b', 'c/d'])
    expect(toggleFavoriteModel(start, 'a/b')).toEqual([])
    expect(start).toEqual(['a/b'])
  })
})
