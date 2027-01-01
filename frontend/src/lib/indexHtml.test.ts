import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const html = readFileSync('index.html', 'utf8')

it('applies a cached theme before the bundle loads', () => {
  expect(html).toContain('chatbot.theme')
  expect(html).toContain('dark-warm')
  expect(html).toContain('dark-neutral')
  expect(html.indexOf('chatbot.theme')).toBeLessThan(
    html.indexOf('/src/main.tsx'),
  )
})

it('applies a cached text size before the bundle loads', () => {
  expect(html).toContain('chatbot.fontSize')
  expect(html).toContain('compact')
  expect(html).toContain('large')
  expect(html.indexOf('chatbot.fontSize')).toBeLessThan(
    html.indexOf('/src/main.tsx'),
  )
})

it('names the document Chat before the bundle runs', () => {
  expect(html).toContain('<title>Chat</title>')
})
