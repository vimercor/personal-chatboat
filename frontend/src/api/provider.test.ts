/** Provider API-key status and mutations. */
import { afterEach, expect, it, vi } from 'vitest'
import { getProvider, removeProviderKey, saveProviderKey } from './settings'

afterEach(() => vi.unstubAllGlobals())

it('reads the provider status', async () => {
  const body = { base_url: 'https://openrouter.ai/api/v1', configured: true, hint: '…efgh' }
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)

  await expect(getProvider()).resolves.toEqual(body)
  expect(fetchMock.mock.calls[0][0]).toBe('/api/settings/provider')
})

it('saves a key with PUT and removes it with DELETE', async () => {
  const body = { base_url: 'https://openrouter.ai/api/v1', configured: true, hint: '…efgh' }
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(JSON.stringify(body), { status: 200 }))
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ ...body, configured: false }), { status: 200 }),
    )
  vi.stubGlobal('fetch', fetchMock)

  await saveProviderKey('sk-or-v1-abcdefgh')
  await removeProviderKey()

  expect(fetchMock.mock.calls[0][0]).toBe('/api/settings/provider')
  expect(fetchMock.mock.calls[0][1].method).toBe('PUT')
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
    key: 'sk-or-v1-abcdefgh',
  })
  expect(fetchMock.mock.calls[1][1].method).toBe('DELETE')
})
