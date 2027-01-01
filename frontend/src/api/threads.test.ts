import { afterEach, describe, expect, it, vi } from 'vitest'
import { getMessages } from './threads'

afterEach(() => vi.unstubAllGlobals())

function stubMessages() {
  const fetchMock = vi.fn().mockImplementation(async () =>
    new Response(JSON.stringify([]), { status: 200 }),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('threads API pagination', () => {
  it('keeps the original messages path when no options are passed', async () => {
    const fetchMock = stubMessages()

    await getMessages(5)

    expect(fetchMock.mock.calls[0][0]).toBe('/api/threads/5/messages')
  })

  it('sends limit and before_id query params when provided', async () => {
    const fetchMock = stubMessages()

    await getMessages(5, { limit: 100 })
    await getMessages(5, { limit: 100, beforeId: 42 })

    expect(fetchMock.mock.calls[0][0]).toBe('/api/threads/5/messages?limit=100')
    expect(fetchMock.mock.calls[1][0]).toBe(
      '/api/threads/5/messages?limit=100&before_id=42',
    )
  })
})
