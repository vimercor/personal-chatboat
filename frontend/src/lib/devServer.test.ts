/** Guards the dev server: fixed port, one local proxy target, no stray hosts. */
import { expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const config = readFileSync('vite.config.ts', 'utf8')

it('pins the dev server to localhost:5173', () => {
  expect(config).toMatch(/port:\s*5173/)
  expect(config).toMatch(/strictPort:\s*true/)
})

it('forwards /api to the local backend and nowhere else', () => {
  expect(config).toMatch(/proxy:\s*\{/)
  expect(config).toMatch(/target:\s*'http:\/\/localhost:8000'/)
  expect(config).not.toMatch(/chatbot\.localhost/)
})

it('never refers to port 8080', () => {
  const sources = readdirSync('src', { recursive: true })
    .map(String)
    .filter((name) => /\.(ts|tsx|css)$/.test(name))
    // This guard names the forbidden port; it is not a reference to it.
    .filter((name) => !name.endsWith('devServer.test.ts'))
    .map((name) => readFileSync(join('src', name), 'utf8'))

  expect(config).not.toMatch(/8080/)
  expect(sources.filter((text) => text.includes('8080'))).toEqual([])
})
