import { beforeEach, expect, it } from 'vitest'
import {
  DEFAULT_THEME,
  THEMES,
  THEME_STORAGE_KEY,
  applyTheme,
  isThemeId,
  readCachedTheme,
} from './themes'

beforeEach(() => {
  localStorage.clear()
  delete document.documentElement.dataset.theme
})

it('registers three complete themes', () => {
  expect(THEMES.map((theme) => theme.id)).toEqual([
    'light',
    'dark-warm',
    'dark-neutral',
  ])
  expect(THEMES.every((theme) => theme.swatches.length === 5)).toBe(true)
  expect(
    THEMES.every((theme) =>
      theme.swatches.every((swatch) => /^#[0-9a-f]{6}$/i.test(swatch)),
    ),
  ).toBe(true)
})

it('applies and caches a theme', () => {
  applyTheme('dark-neutral')
  expect(document.documentElement.dataset.theme).toBe('dark-neutral')
  expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark-neutral')
})

it('falls back for junk ids', () => {
  expect(isThemeId('sepia')).toBe(false)
  localStorage.setItem(THEME_STORAGE_KEY, 'sepia')
  expect(readCachedTheme()).toBe(DEFAULT_THEME)
  applyTheme('sepia' as never)
  expect(document.documentElement.dataset.theme).toBe('light')
})
