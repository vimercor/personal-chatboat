/** Guards the theme system: components must use tokens, never raw colours. */
import { expect, it } from 'vitest'

const HEX = /#[0-9a-fA-F]{3,8}\b/
const RGB = /\brgba?\(/

const SOURCES = import.meta.glob('../**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

it('keeps colour literals out of components', () => {
  const offenders = Object.entries(SOURCES)
    .filter(([path]) => !path.includes('.test.'))
    // The registry carries literal swatches for the Settings preview only.
    .filter(([path]) => !path.endsWith('/themes.ts'))
    .filter(([, text]) => HEX.test(text) || RGB.test(text))
    .map(([path]) => path)

  expect(offenders).toEqual([])
})
